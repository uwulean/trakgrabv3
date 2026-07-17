use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use futures_util::StreamExt;
use id3::{
    frame::{Picture, PictureType},
    Frame, Tag, TagLike, Version,
};
use reqwest::{
    header::{CONTENT_TYPE, REFERER, USER_AGENT},
    Client,
};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use url::Url;

const BASE_URL: &str = "https://traktrain.com";
const AUDIO_BASE_URL: &str = "https://d2lvs3zi8kbddv.cloudfront.net/";
const USER_AGENT_VALUE: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 TrakGrab/3.0";

#[derive(Debug, thiserror::Error)]
enum AppError {
    #[error("Network request failed: {0}")]
    Network(#[from] reqwest::Error),
    #[error("Traktrain returned an unexpected response: {0}")]
    Site(String),
    #[error("That does not look like a Traktrain producer or track link")]
    InvalidInput,
    #[error("The producer profile could not be found")]
    NotFound,
    #[error("File operation failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("Metadata could not be written: {0}")]
    Metadata(#[from] id3::Error),
}

type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSuggestion {
    name: String,
    slug: String,
    url: String,
    score: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    id: u64,
    title: String,
    artist: String,
    artist_slug: String,
    user_id: u64,
    bpm: Option<u16>,
    tags: Vec<String>,
    image_url: String,
    preview_url: String,
    track_url: String,
    price: String,
    verified_profile: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileResponse {
    name: String,
    slug: String,
    url: String,
    avatar_url: String,
    tracks: Vec<Track>,
    ads_rejected: usize,
    pages_scanned: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    track: Track,
    download_dir: String,
    filename_template: String,
    duplicate_policy: String,
    subfolder_by_artist: bool,
    embed_metadata: bool,
    embed_cover: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOutcome {
    status: String,
    path: Option<String>,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    track_id: u64,
    received: u64,
    total: Option<u64>,
    percent: f64,
}

#[derive(Debug, Deserialize)]
struct SiteSearchItem {
    text: String,
    link: String,
}

fn new_client() -> AppResult<Client> {
    Ok(Client::builder()
        .cookie_store(true)
        .redirect(reqwest::redirect::Policy::limited(8))
        .user_agent(USER_AGENT_VALUE)
        .timeout(std::time::Duration::from_secs(35))
        .build()?)
}

fn selector(input: &str) -> AppResult<Selector> {
    Selector::parse(input).map_err(|_| AppError::Site(format!("invalid parser selector: {input}")))
}

fn normalize_token(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn similarity_score(query: &str, name: &str, slug: &str) -> u16 {
    let q = normalize_token(query);
    let n = normalize_token(name);
    let s = normalize_token(slug);
    if q.is_empty() {
        return 0;
    }
    if q == n || q == s {
        return 100;
    }
    if n.starts_with(&q) || s.starts_with(&q) {
        let closest_length = [n.len(), s.len()]
            .into_iter()
            .filter(|length| *length >= q.len())
            .map(|length| length - q.len())
            .min()
            .unwrap_or(12);
        return 98u16.saturating_sub(closest_length.min(18) as u16);
    }
    if n.contains(&q) || s.contains(&q) {
        return 86;
    }

    let candidate = if n.len().abs_diff(q.len()) <= s.len().abs_diff(q.len()) {
        n
    } else {
        s
    };
    let mut previous = vec![0usize; candidate.len() + 1];
    for (i, qc) in q.chars().enumerate() {
        let mut current = vec![0usize; candidate.len() + 1];
        for (j, cc) in candidate.chars().enumerate() {
            current[j + 1] = if qc == cc {
                previous[j] + 1
            } else {
                current[j].max(previous[j + 1])
            };
        }
        previous = current;
        if i > 80 {
            break;
        }
    }
    let lcs = *previous.last().unwrap_or(&0) as f64;
    ((200.0 * lcs / (q.len() + candidate.len()).max(1) as f64).round() as u16).min(80)
}

fn clean_profile_link(link: &str) -> Option<(String, String)> {
    if link.contains('#') {
        return None;
    }
    let url = Url::parse(&format!(
        "{BASE_URL}{}",
        if link.starts_with('/') {
            link
        } else {
            return None;
        }
    ))
    .ok()?;
    let mut segments = url.path_segments()?.filter(|part| !part.is_empty());
    let slug = segments.next()?.to_string();
    if segments.next().is_some() {
        return None;
    }
    let reserved = [
        "beats",
        "music",
        "kits",
        "tags",
        "filter",
        "search",
        "profile",
        "cart",
        "top-charts",
        "about",
        "terms",
        "faq",
        "blog",
        "t",
    ];
    if reserved.iter().any(|item| item.eq_ignore_ascii_case(&slug)) {
        return None;
    }
    Some((slug.clone(), format!("{BASE_URL}/{slug}")))
}

async fn search_artists_impl(query: &str) -> AppResult<Vec<ArtistSuggestion>> {
    let query = query.trim();
    if query.len() < 2 {
        return Ok(Vec::new());
    }
    if query.contains("traktrain.com/") {
        let candidate_url = if query.starts_with("http") {
            query.to_string()
        } else {
            format!("https://{query}")
        };
        if let Ok(url) = Url::parse(&candidate_url) {
            if let Some(slug) = url
                .path_segments()
                .and_then(|mut value| value.next())
                .filter(|value| !value.is_empty() && *value != "t")
            {
                return Ok(vec![ArtistSuggestion {
                    name: slug.to_string(),
                    slug: slug.to_string(),
                    url: format!("{BASE_URL}/{slug}"),
                    score: 100,
                }]);
            }
        }
    }

    let client = new_client()?;
    let home = client
        .get(BASE_URL)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    let csrf = {
        let document = Html::parse_document(&home);
        document
            .select(&selector("input[name=\"csrfToken\"]")?)
            .next()
            .and_then(|node| node.value().attr("value"))
            .map(str::to_string)
            .ok_or_else(|| AppError::Site("search token was not present".into()))?
    };
    let response = client
        .post(format!("{BASE_URL}/search"))
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Csrf-Token", csrf)
        .header(REFERER, format!("{BASE_URL}/"))
        .form(&[("query", query)])
        .send()
        .await?
        .error_for_status()?;
    let items: Vec<SiteSearchItem> = response.json().await?;
    let mut seen = HashSet::new();
    let mut results = items
        .into_iter()
        .filter_map(|item| {
            let (slug, url) = clean_profile_link(&item.link)?;
            if !seen.insert(slug.to_lowercase()) {
                return None;
            }
            Some(ArtistSuggestion {
                score: similarity_score(query, &item.text, &slug),
                name: item.text,
                slug,
                url,
            })
        })
        .collect::<Vec<_>>();
    results.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    results.truncate(12);
    Ok(results)
}

fn data_info_from_html(html: &str) -> Vec<Value> {
    let document = Html::parse_fragment(html);
    let mut values = Vec::new();
    if let Ok(play_selector) = Selector::parse("[data-player-info]") {
        values.extend(
            document
                .select(&play_selector)
                .filter_map(|node| node.value().attr("data-player-info"))
                .filter_map(|raw| serde_json::from_str::<Value>(raw).ok()),
        );
    }

    // Profile fragments use data-player-info attributes, while individual
    // track pages currently initialize the same payload through FixedPlayer.
    let mut offset = 0;
    while let Some(relative) = html[offset..].find("FixedPlayer(") {
        let marker_end = offset + relative + "FixedPlayer(".len();
        let Some(open_relative) = html[marker_end..].find('{') else {
            break;
        };
        let start = marker_end + open_relative;
        if let Some(end) = matching_json_object_end(html, start) {
            if let Ok(value) = serde_json::from_str::<Value>(&html[start..=end]) {
                values.push(value);
            }
            offset = end + 1;
        } else {
            offset = marker_end;
        }
    }
    values
}

fn matching_json_object_end(source: &str, start: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (relative, character) in source[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == '"' {
                in_string = false;
            }
            continue;
        }
        match character {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(start + relative);
                }
            }
            _ => {}
        }
    }
    None
}

fn value_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn value_u64(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or_default()
}

fn track_from_value(
    value: &Value,
    expected_slug: &str,
    canonical_user: Option<u64>,
) -> Option<Track> {
    if value
        .get("isFeatured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    if value.get("isKit").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    let producer_link = value_string(value, "producerLink");
    let artist_slug = producer_link
        .trim_matches('/')
        .split('?')
        .next()
        .unwrap_or_default()
        .to_string();
    if !artist_slug.eq_ignore_ascii_case(expected_slug) {
        return None;
    }
    let user_id = value_u64(value, "user_id");
    if canonical_user.is_some_and(|expected| expected != user_id) {
        return None;
    }
    let id = value_u64(value, "id");
    let src = value_string(value, "src");
    if id == 0 || src.is_empty() {
        return None;
    }
    let tags = value
        .get("tags")
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    Some(Track {
        id,
        title: value_string(value, "name"),
        artist: value_string(value, "brand"),
        artist_slug,
        user_id,
        bpm: value
            .get("bpm")
            .and_then(Value::as_u64)
            .filter(|bpm| *bpm > 0)
            .and_then(|bpm| u16::try_from(bpm).ok()),
        tags,
        image_url: value_string(value, "imageOriginal"),
        preview_url: format!("{AUDIO_BASE_URL}{src}"),
        track_url: format!("{BASE_URL}/t/{id}"),
        price: value_string(value, "lowestPrice"),
        verified_profile: true,
    })
}

async fn profile_url_from_input(client: &Client, input: &str) -> AppResult<Url> {
    let trimmed = input.trim();
    let parsed = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Url::parse(trimmed).map_err(|_| AppError::InvalidInput)?
    } else if trimmed.contains("traktrain.com/") {
        Url::parse(&format!("https://{trimmed}")).map_err(|_| AppError::InvalidInput)?
    } else {
        Url::parse(&format!("{BASE_URL}/{}", trimmed.trim_matches('/')))
            .map_err(|_| AppError::InvalidInput)?
    };
    let host = parsed.host_str().unwrap_or_default();
    if host != "traktrain.com" && host != "www.traktrain.com" {
        return Err(AppError::InvalidInput);
    }
    let segments = parsed
        .path_segments()
        .map(|parts| parts.filter(|part| !part.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    if segments.first().is_some_and(|segment| *segment == "t") {
        let page = client
            .get(parsed.clone())
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        let info = data_info_from_html(&page)
            .into_iter()
            .next()
            .ok_or(AppError::NotFound)?;
        let producer_link = value_string(&info, "producerLink");
        return Url::parse(&format!("{BASE_URL}{producer_link}"))
            .map_err(|_| AppError::InvalidInput);
    }
    let slug = segments.first().ok_or(AppError::InvalidInput)?;
    Url::parse(&format!("{BASE_URL}/{slug}")).map_err(|_| AppError::InvalidInput)
}

async fn fetch_profile_impl(input: &str) -> AppResult<ProfileResponse> {
    let client = new_client()?;
    let profile_url = profile_url_from_input(&client, input).await?;
    let response = client.get(profile_url.clone()).send().await?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::NotFound);
    }
    let page = response.error_for_status()?.text().await?;
    let slug = profile_url
        .path_segments()
        .and_then(|mut parts| parts.next())
        .unwrap_or_default()
        .to_string();
    let (name, avatar_url, endpoint) = {
        let document = Html::parse_document(&page);
        if document.select(&selector(".title-404")?).next().is_some() {
            return Err(AppError::NotFound);
        }
        let name = document
            .select(&selector(".profile-heading--name")?)
            .next()
            .map(|node| node.text().collect::<String>().trim().to_string())
            .or_else(|| {
                document
                    .select(&Selector::parse("meta[property=\"og:title\"]").ok()?)
                    .next()
                    .and_then(|node| node.value().attr("content"))
                    .map(str::to_string)
            })
            .filter(|value| !value.is_empty())
            .ok_or(AppError::NotFound)?;
        let avatar_url = document
            .select(&selector("._js-profile-image")?)
            .next()
            .and_then(|node| node.value().attr("src"))
            .or_else(|| {
                document
                    .select(&Selector::parse("meta[property=\"og:image\"]").ok()?)
                    .next()
                    .and_then(|node| node.value().attr("content"))
            })
            .unwrap_or_default()
            .to_string();
        let endpoint = document
            .select(&selector("form.js-filter-form[data-endpoint]")?)
            .next()
            .and_then(|node| node.value().attr("data-endpoint"))
            .map(str::to_string)
            .ok_or_else(|| AppError::Site("this profile has no track endpoint".into()))?;
        (name, avatar_url, endpoint)
    };

    let mut tracks = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut canonical_user = None;
    let mut ads_rejected = 0usize;
    let mut pages_scanned = 0usize;
    for page_number in 1..=100usize {
        let page_value = page_number.to_string();
        let payload: Value = client
            .get(format!("{BASE_URL}{endpoint}"))
            .header("X-Requested-With", "XMLHttpRequest")
            .header(REFERER, profile_url.as_str())
            .query(&[
                ("search", ""),
                ("sort", "latest"),
                ("page", page_value.as_str()),
            ])
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        pages_scanned += 1;
        let content = payload
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let raw_items = data_info_from_html(content);
        if raw_items.is_empty() {
            break;
        }
        let mut new_ids = 0usize;
        for value in raw_items {
            let raw_id = value_u64(&value, "id");
            if raw_id == 0 || !seen_ids.insert(raw_id) {
                continue;
            }
            new_ids += 1;
            if let Some(track) = track_from_value(&value, &slug, canonical_user) {
                if canonical_user.is_none() {
                    canonical_user = Some(track.user_id);
                }
                tracks.push(track);
            } else {
                ads_rejected += 1;
            }
        }
        if new_ids == 0 {
            break;
        }
    }

    Ok(ProfileResponse {
        name,
        slug,
        url: profile_url.to_string(),
        avatar_url,
        tracks,
        ads_rejected,
        pages_scanned,
    })
}

fn sanitize_component(input: &str) -> String {
    let invalid = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let mut output = input
        .chars()
        .map(|character| {
            if invalid.contains(&character) || character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect::<String>();
    output = output
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches([' ', '.'])
        .to_string();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if output.is_empty() {
        output = "Untitled".into();
    }
    if reserved
        .iter()
        .any(|name| name.eq_ignore_ascii_case(&output))
    {
        output.insert(0, '_');
    }
    output.chars().take(170).collect()
}

fn default_download_dir() -> PathBuf {
    dirs::download_dir()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        .join("TrakGrab")
}

fn target_path(request: &DownloadRequest) -> AppResult<PathBuf> {
    let mut directory = if request.download_dir.trim().is_empty() {
        default_download_dir()
    } else {
        PathBuf::from(request.download_dir.trim())
    };
    if request.subfolder_by_artist {
        directory.push(sanitize_component(&request.track.artist));
    }
    let bpm = request
        .track
        .bpm
        .map(|value| value.to_string())
        .unwrap_or_default();
    let rendered = request
        .filename_template
        .replace("{artist}", &request.track.artist)
        .replace("{title}", &request.track.title)
        .replace("{bpm}", &bpm)
        .replace("{id}", &request.track.id.to_string());
    directory.push(format!("{}.mp3", sanitize_component(&rendered)));
    Ok(directory)
}

fn resolve_duplicate(mut path: PathBuf, policy: &str) -> AppResult<Option<PathBuf>> {
    if !path.exists() {
        return Ok(Some(path));
    }
    match policy {
        "overwrite" => Ok(Some(path)),
        "rename" => {
            let parent = path.parent().unwrap_or(Path::new(".")).to_path_buf();
            let stem = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("track")
                .to_string();
            let extension = path
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("mp3");
            for index in 2..=9999 {
                let candidate = parent.join(format!("{stem} ({index}).{extension}"));
                if !candidate.exists() {
                    path = candidate;
                    return Ok(Some(path));
                }
            }
            Err(AppError::Io(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                "too many duplicate files",
            )))
        }
        _ => Ok(None),
    }
}

async fn write_metadata(path: PathBuf, track: Track, cover: Option<Vec<u8>>) -> AppResult<()> {
    tokio::task::spawn_blocking(move || -> AppResult<()> {
        let mut tag = Tag::read_from_path(&path).unwrap_or_else(|_| Tag::new());
        tag.set_title(&track.title);
        tag.set_artist(&track.artist);
        if let Some(bpm) = track.bpm {
            tag.set_text("TBPM", bpm.to_string());
        }
        tag.add_frame(Frame::link("WOAS", track.track_url.clone()));
        tag.add_frame(id3::frame::Comment {
            lang: "eng".into(),
            description: "TrakGrab".into(),
            text: "Downloaded with TrakGrab. No beat license or usage rights are included.".into(),
        });
        if let Some(data) = cover {
            tag.add_frame(Picture {
                mime_type: "image/jpeg".into(),
                picture_type: PictureType::CoverFront,
                description: "Cover".into(),
                data,
            });
        }
        tag.write_to_path(path, Version::Id3v24)?;
        Ok(())
    })
    .await
    .map_err(|error| AppError::Site(format!("metadata worker stopped: {error}")))??;
    Ok(())
}

async fn download_track_impl(
    app: Option<&AppHandle>,
    request: DownloadRequest,
) -> AppResult<DownloadOutcome> {
    if !request.track.verified_profile {
        return Ok(DownloadOutcome {
            status: "not_available".into(),
            path: None,
            message: "This track was not bound to the requested producer profile.".into(),
        });
    }
    let client = new_client()?;
    let download_url = Url::parse(&request.track.preview_url)
        .map_err(|_| AppError::Site("the audio URL was invalid".into()))?;
    if download_url.scheme() != "https" {
        return Err(AppError::Site("the audio URL was not secure".into()));
    }
    let host = download_url.host_str().unwrap_or_default();
    if !host.ends_with(".cloudfront.net") {
        return Err(AppError::Site(
            "the audio used an unexpected media host".into(),
        ));
    }

    let initial_path = target_path(&request)?;
    tokio::fs::create_dir_all(initial_path.parent().unwrap_or(Path::new("."))).await?;
    let Some(path) = resolve_duplicate(initial_path, &request.duplicate_policy)? else {
        return Ok(DownloadOutcome {
            status: "skipped".into(),
            path: None,
            message: "A file with this name already exists.".into(),
        });
    };
    let partial_path = path.with_extension("mp3.part");
    let response = client
        .get(download_url)
        .header(REFERER, &request.track.track_url)
        .send()
        .await?
        .error_for_status()?;
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_lowercase();
    if content_type.contains("text/html")
        || (!content_type.contains("audio") && !content_type.contains("octet-stream"))
    {
        return Ok(DownloadOutcome {
            status: "not_available".into(),
            path: None,
            message: "Traktrain did not return playable audio for this track.".into(),
        });
    }
    let total = response.content_length();
    let mut received = 0u64;
    let mut file = tokio::fs::File::create(&partial_path).await?;
    let mut stream = response.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                drop(file);
                let _ = tokio::fs::remove_file(&partial_path).await;
                return Err(error.into());
            }
        };
        file.write_all(&chunk).await?;
        received += chunk.len() as u64;
        let percent = total
            .filter(|value| *value > 0)
            .map(|value| received as f64 * 100.0 / value as f64)
            .unwrap_or(0.0);
        if let Some(app) = app {
            let _ = app.emit(
                "download-progress",
                ProgressPayload {
                    track_id: request.track.id,
                    received,
                    total,
                    percent,
                },
            );
        }
    }
    file.flush().await?;
    drop(file);
    if received < 1024 {
        let _ = tokio::fs::remove_file(&partial_path).await;
        return Err(AppError::Site(
            "the downloaded file was unexpectedly small".into(),
        ));
    }
    if path.exists() {
        tokio::fs::remove_file(&path).await?;
    }
    tokio::fs::rename(&partial_path, &path).await?;

    if request.embed_metadata {
        let cover = if request.embed_cover && !request.track.image_url.is_empty() {
            match client
                .get(&request.track.image_url)
                .header(USER_AGENT, USER_AGENT_VALUE)
                .send()
                .await
            {
                Ok(response) => match response.error_for_status() {
                    Ok(response) => response.bytes().await.ok().map(|bytes| bytes.to_vec()),
                    Err(_) => None,
                },
                Err(_) => None,
            }
        } else {
            None
        };
        write_metadata(path.clone(), request.track.clone(), cover).await?;
    }
    let saved_file = tokio::fs::metadata(&path).await?;
    if !saved_file.is_file() || saved_file.len() < 1024 {
        return Err(AppError::Site(
            "the finished file could not be verified in the download folder".into(),
        ));
    }
    Ok(DownloadOutcome {
        status: "saved".into(),
        path: Some(path.to_string_lossy().to_string()),
        message: "Saved and verified in the download folder.".into(),
    })
}

async fn load_preview_audio_impl(track: &Track) -> AppResult<String> {
    if !track.verified_profile {
        return Err(AppError::Site(
            "this track is not bound to the selected producer".into(),
        ));
    }
    let audio_url = Url::parse(&track.preview_url)
        .map_err(|_| AppError::Site("the audio URL was invalid".into()))?;
    if audio_url.scheme() != "https"
        || !audio_url
            .host_str()
            .unwrap_or_default()
            .ends_with(".cloudfront.net")
    {
        return Err(AppError::Site("the audio source was not trusted".into()));
    }
    let response = new_client()?
        .get(audio_url)
        .header(REFERER, &track.track_url)
        .send()
        .await?
        .error_for_status()?;
    if response
        .content_length()
        .is_some_and(|length| length > 30 * 1024 * 1024)
    {
        return Err(AppError::Site(
            "the audio file was unexpectedly large".into(),
        ));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("audio/mpeg")
        .split(';')
        .next()
        .unwrap_or("audio/mpeg")
        .to_string();
    if !content_type.starts_with("audio/") && content_type != "application/octet-stream" {
        return Err(AppError::Site(
            "Traktrain did not return playable audio".into(),
        ));
    }
    let bytes = response.bytes().await?;
    if bytes.len() < 1024 || bytes.len() > 30 * 1024 * 1024 {
        return Err(AppError::Site(
            "the audio response had an invalid size".into(),
        ));
    }
    let mime = if content_type == "application/octet-stream" {
        "audio/mpeg"
    } else {
        &content_type
    };
    Ok(format!(
        "data:{mime};base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}

#[tauri::command]
async fn search_artists(query: String) -> Result<Vec<ArtistSuggestion>, String> {
    search_artists_impl(&query)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_profile(input: String) -> Result<ProfileResponse, String> {
    fetch_profile_impl(&input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn download_track(
    app: AppHandle,
    request: DownloadRequest,
) -> Result<DownloadOutcome, String> {
    download_track_impl(Some(&app), request)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn load_preview_audio(track: Track) -> Result<String, String> {
    load_preview_audio_impl(&track)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn default_download_path() -> String {
    default_download_dir().to_string_lossy().to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            search_artists,
            fetch_profile,
            download_track,
            load_preview_audio,
            default_download_path
        ])
        .run(tauri::generate_context!())
        .expect("failed to run TrakGrab");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_partial_names_without_exact_spelling() {
        assert!(
            similarity_score("real king", "Marrgielaa / 1realkingslime", "1realkingslime") >= 80
        );
        assert_eq!(similarity_score("tepprodct", "tepProdct", "tepprodct"), 100);
    }

    #[test]
    fn sanitizes_windows_filenames_and_reserved_names() {
        assert_eq!(sanitize_component("a <bad>: title?."), "a bad title");
        assert_eq!(sanitize_component("CON"), "_CON");
    }

    #[test]
    fn rejects_featured_and_foreign_tracks() {
        let featured = serde_json::json!({"id": 1, "name": "Ad", "brand": "Other", "producerLink": "/other", "user_id": 2, "src": "x.mp3", "isFeatured": true});
        let foreign = serde_json::json!({"id": 2, "name": "Ad", "brand": "Other", "producerLink": "/other", "user_id": 2, "src": "x.mp3", "isFeatured": false});
        assert!(track_from_value(&featured, "artist", None).is_none());
        assert!(track_from_value(&foreign, "artist", None).is_none());
    }

    #[test]
    fn reads_track_payload_from_fixed_player_script() {
        let html = r#"<script>const fp1 = FixedPlayer({"id":10,"name":"Braces { in title }","producerLink":"/artist","user_id":8,"src":"preview.mp3","free_download":true,"isFeatured":false}, true);</script>"#;
        let values = data_info_from_html(html);
        assert_eq!(values.len(), 1);
        assert_eq!(value_u64(&values[0], "id"), 10);
        assert_eq!(value_string(&values[0], "producerLink"), "/artist");
        assert_eq!(
            values[0].get("free_download").and_then(Value::as_bool),
            Some(true)
        );
    }

    #[tokio::test]
    #[ignore = "live Traktrain smoke test"]
    async fn live_partial_search_finds_producer() {
        let results = search_artists_impl("1realking")
            .await
            .expect("search should succeed");
        assert!(results
            .iter()
            .any(|artist| artist.slug.eq_ignore_ascii_case("1realkingslime")));
    }

    #[tokio::test]
    #[ignore = "live Traktrain smoke test"]
    async fn live_profile_contains_only_bound_tracks() {
        let profile = fetch_profile_impl("1realkingslime")
            .await
            .expect("profile should load");
        assert!(!profile.tracks.is_empty());
        assert!(profile.tracks.iter().all(|track| track
            .artist_slug
            .eq_ignore_ascii_case("1realkingslime")
            && track.verified_profile));
    }

    #[tokio::test]
    #[ignore = "live Traktrain smoke test"]
    async fn live_preview_endpoint_returns_audio() {
        let profile = fetch_profile_impl("1realkingslime")
            .await
            .expect("profile should load");
        let track = profile.tracks.first().expect("profile should have a track");
        let audio = load_preview_audio_impl(track)
            .await
            .expect("audio request should succeed");
        assert!(audio.starts_with("data:audio/"));
        assert!(audio.len() > 1024);
    }

    #[tokio::test]
    #[ignore = "downloads live audio into a temporary folder"]
    async fn live_download_writes_verified_audio_and_metadata() {
        let profile = fetch_profile_impl("boolymon")
            .await
            .expect("profile should load");
        let track = profile
            .tracks
            .first()
            .expect("profile should have a track")
            .clone();
        let temporary = tempfile::tempdir().expect("temporary directory should be created");
        let request = DownloadRequest {
            track: track.clone(),
            download_dir: temporary.path().to_string_lossy().to_string(),
            filename_template: "{artist} — {title}".into(),
            duplicate_policy: "skip".into(),
            subfolder_by_artist: true,
            embed_metadata: true,
            embed_cover: false,
        };
        let outcome = download_track_impl(None, request)
            .await
            .expect("audio download should succeed");
        assert_eq!(outcome.status, "saved");
        let saved_path = PathBuf::from(outcome.path.expect("saved outcome should include a path"));
        let metadata = std::fs::metadata(&saved_path).expect("saved file should exist");
        assert!(metadata.is_file() && metadata.len() > 1024);
        let tag =
            Tag::read_from_path(saved_path).expect("saved file should have readable ID3 tags");
        assert_eq!(tag.title(), Some(track.title.as_str()));
        assert_eq!(tag.artist(), Some(track.artist.as_str()));
    }
}
