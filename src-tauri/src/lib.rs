mod output;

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
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use url::Url;

const BASE_URL: &str = "https://traktrain.com";
const AUDIO_BASE_URL: &str = "https://d2lvs3zi8kbddv.cloudfront.net/";
const USER_AGENT_VALUE: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 TrakGrab/3.1";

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
    #[serde(default)]
    created_at: Option<String>,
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

fn new_client() -> AppResult<Client> {
    Ok(Client::builder()
        .cookie_store(true)
        .redirect(reqwest::redirect::Policy::limited(8))
        .user_agent(USER_AGENT_VALUE)
        .timeout(std::time::Duration::from_secs(35))
        .build()?)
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

fn site_link(link: &str) -> Option<Url> {
    let base = Url::parse(BASE_URL).ok()?;
    let url = base.join(link).ok()?;
    (matches!(url.host_str(), Some("traktrain.com" | "www.traktrain.com"))
        && url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn clean_profile_link(link: &str) -> Option<(String, String)> {
    let url = site_link(link)?;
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

// The public web client uses the v3 JSON API for autocomplete and catalogue pages.
async fn site_data(request: reqwest::RequestBuilder) -> AppResult<Value> {
    let response = request.send().await?;
    match response.status() {
        reqwest::StatusCode::NOT_FOUND => return Err(AppError::NotFound),
        reqwest::StatusCode::FORBIDDEN => {
            return Err(AppError::Site("Traktrain denied access (403)".into()))
        }
        reqwest::StatusCode::TOO_MANY_REQUESTS => {
            return Err(AppError::Site(
                "too many requests. Please wait and retry.".into(),
            ))
        }
        _ => {}
    }
    let payload: Value = response.error_for_status()?.json().await?;
    if payload["success"] != true || !payload["data"].is_object() {
        return Err(AppError::Site("the public API did not return data".into()));
    }
    Ok(payload)
}

fn text_field<'a>(object: &'a Value, key: &str) -> Option<&'a str> {
    object
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn suggestions(query: &str, payload: &Value) -> AppResult<Vec<ArtistSuggestion>> {
    let items = payload["data"]["producers"]
        .as_array()
        .ok_or_else(|| AppError::Site("missing producer search results".into()))?;
    let mut seen = HashSet::new();
    let mut results = items
        .iter()
        .filter_map(|item| {
            let (slug, url) = clean_profile_link(text_field(item, "shortUrl")?)?;
            if !seen.insert(slug.to_lowercase()) {
                return None;
            }
            let name = text_field(item, "artistName").unwrap_or(&slug).to_owned();
            Some(ArtistSuggestion {
                score: similarity_score(query, &name, &slug),
                name,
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

async fn search_artists_impl(query: &str) -> AppResult<Vec<ArtistSuggestion>> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let payload = site_data(
        new_client()?
            .get(format!("{BASE_URL}/api/v3/search/producers"))
            .query(&[("q", query), ("page", "1"), ("perPage", "12")]),
    )
    .await?;
    suggestions(query, &payload)
}

fn image_url(path: Option<&str>) -> String {
    path.map(|path| {
        format!(
            "https://img.traktrain.com/p/md/{}",
            path.trim_start_matches('/')
        )
    })
    .unwrap_or_default()
}

fn track_from_value(row: &Value, expected_slug: &str, owner: Option<u64>) -> Option<Track> {
    let producer = &row["producer"];
    let track = &row["track"];
    let user_id = producer["userId"].as_u64()?;
    let artist_slug = text_field(producer, "shortUrl")?;
    let id = track["id"].as_u64()?;
    if id == 0
        || user_id == 0
        || track["userId"].as_u64() != Some(user_id)
        || owner.is_some_and(|expected| expected != user_id)
        || !artist_slug.eq_ignore_ascii_case(expected_slug)
        || row["isFeatured"] == true
        || track["drumKit"] == true
        || track["privateTrack"] == true
        || track["unlisted"] == true
        || track["trackStatus"] != "published"
    {
        return None;
    }
    let src = text_field(track, "link")?;
    let tags = text_field(track, "tags")
        .unwrap_or_default()
        .split([',', '/', '\\'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    Some(Track {
        id,
        title: text_field(track, "name")?.into(),
        artist: text_field(producer, "artistName")
            .unwrap_or(artist_slug)
            .into(),
        artist_slug: artist_slug.into(),
        user_id,
        bpm: track["info"]["bpm"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n > 0),
        tags,
        image_url: image_url(text_field(track, "image")),
        preview_url: format!("{AUDIO_BASE_URL}{}", src.trim_start_matches('/')),
        track_url: format!("{BASE_URL}/t/{id}"),
        created_at: text_field(&track["info"], "created").map(str::to_owned),
        price: row["minPrice"]
            .as_number()
            .map(ToString::to_string)
            .unwrap_or_default(),
        verified_profile: true,
    })
}

async fn profile_slug(client: &Client, input: &str) -> AppResult<String> {
    let input = input.trim().trim_start_matches('@');
    let link = if input.starts_with("traktrain.com/") || input.starts_with("www.traktrain.com/") {
        format!("https://{input}")
    } else {
        input.replacen("http://", "https://", 1)
    };
    let url =
        site_link(link.split('#').next().unwrap_or_default()).ok_or(AppError::InvalidInput)?;
    if let Some(path) = url.path().strip_prefix("/t/") {
        let id = path
            .split('/')
            .next()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|n| *n > 0)
            .ok_or(AppError::InvalidInput)?;
        let payload = site_data(client.get(format!("{BASE_URL}/api/v3/track/{id}"))).await?;
        let producer =
            text_field(&payload["data"]["producer"], "shortUrl").ok_or(AppError::NotFound)?;
        return clean_profile_link(producer)
            .map(|p| p.0)
            .ok_or(AppError::InvalidInput);
    }
    clean_profile_link(url.as_str())
        .map(|p| p.0)
        .ok_or(AppError::InvalidInput)
}

fn append_catalogue_page(
    profile: &mut ProfileResponse,
    seen: &mut HashSet<u64>,
    payload: &Value,
) -> AppResult<bool> {
    let rows = payload["data"]["tracks"]
        .as_array()
        .ok_or_else(|| AppError::Site("missing catalogue tracks".into()))?;
    let has_more = payload["meta"]["hasMore"]
        .as_bool()
        .ok_or_else(|| AppError::Site("missing catalogue pagination".into()))?;
    for row in rows {
        let owner = profile.tracks.first().map(|t| t.user_id);
        let Some(track) = track_from_value(row, &profile.slug, owner) else {
            profile.ads_rejected += 1;
            continue;
        };
        if !seen.insert(track.id) {
            continue;
        }
        if owner.is_none() {
            profile.name = track.artist.clone();
            profile.avatar_url = image_url(text_field(&row["producer"], "avatar"));
        }
        profile.tracks.push(track);
    }
    profile.pages_scanned += 1;
    Ok(has_more)
}

async fn fetch_profile_impl(input: &str) -> AppResult<ProfileResponse> {
    let client = new_client()?;
    let slug = profile_slug(&client, input).await?;
    let mut profile = ProfileResponse {
        name: slug.clone(),
        url: format!("{BASE_URL}/{slug}"),
        slug,
        avatar_url: String::new(),
        tracks: Vec::new(),
        ads_rejected: 0,
        pages_scanned: 0,
    };
    let endpoint = format!("{BASE_URL}/api/v3/producer/{}/beats", profile.slug);
    let mut seen = HashSet::new();
    for page in 1..=100 {
        let payload = site_data(
            client
                .get(&endpoint)
                .query(&[("page", page), ("perPage", 20)]),
        )
        .await?;
        if !append_catalogue_page(&mut profile, &mut seen, &payload)? {
            if profile.tracks.is_empty() && profile.ads_rejected > 0 {
                return Err(AppError::Site(
                    "no tracks could be verified for this producer".into(),
                ));
            }
            return Ok(profile);
        }
    }
    Err(AppError::Site(
        "catalogue exceeds the 100-page scan limit".into(),
    ))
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

fn skipped_duplicate() -> DownloadOutcome {
    DownloadOutcome {
        status: "skipped".into(),
        path: None,
        message: "A file with this name already exists.".into(),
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
    let directory = initial_path.parent().unwrap_or(Path::new("."));
    tokio::fs::create_dir_all(directory).await?;
    if request.duplicate_policy == "skip" && initial_path.try_exists()? {
        return Ok(skipped_duplicate());
    }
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
    let (handle, staged) = output::stage(directory)?.into_parts();
    let mut file = tokio::fs::File::from_std(handle);
    let mut stream = response.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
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
    if received < 1024 || total.is_some_and(|expected| received != expected) {
        return Err(AppError::Site("the downloaded file was incomplete".into()));
    }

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
        write_metadata(staged.to_path_buf(), request.track.clone(), cover).await?;
    }
    let policy = request.duplicate_policy;
    let published =
        tokio::task::spawn_blocking(move || output::publish(staged, initial_path, &policy))
            .await
            .map_err(std::io::Error::other)??;
    let Some(path) = published else {
        return Ok(skipped_duplicate());
    };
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
    fn accepts_only_traktrain_producer_links() {
        let expected = clean_profile_link("/artist").unwrap();
        assert_eq!(
            clean_profile_link("https://traktrain.com/artist/?ref=home").unwrap(),
            expected
        );
        for link in [
            "https://example.org/artist",
            "//example.org/artist",
            "/t/12",
            "/search",
            "/artist#beat",
        ] {
            assert!(clean_profile_link(link).is_none());
        }
    }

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
    fn reads_and_ranks_public_producer_results() {
        let payload = serde_json::json!({"data":{"producers":[
            {"artistName":"Artist Two","shortUrl":"artist2"},
            {"artistName":"Artist","shortUrl":"artist"},
            {"artistName":"Duplicate","shortUrl":"ARTIST"},
            {"artistName":"Foreign","shortUrl":"https://example.org/artist"}
        ]}});
        let matches = suggestions("artist", &payload).unwrap();
        assert_eq!(matches.len(), 2);
        assert_eq!(matches[0].url, "https://traktrain.com/artist");
        assert_eq!(matches[0].score, 100);
        assert!(suggestions("artist", &serde_json::json!({"data":{}})).is_err());
    }

    #[test]
    fn binds_catalogue_pages_to_one_producer_and_deduplicates() {
        let row = serde_json::json!({
            "producer":{"shortUrl":"artist","artistName":"Artist","userId":7,"avatar":"7/a.jpg"},
            "track":{"id":1,"userId":7,"trackStatus":"published","name":"Title","link":"7/one.mp3","tags":"ambient, piano","info":{"bpm":120}},
            "isFeatured":false
        });
        let mut profile = ProfileResponse {
            name: "artist".into(),
            slug: "artist".into(),
            url: "https://traktrain.com/artist".into(),
            avatar_url: String::new(),
            tracks: vec![],
            ads_rejected: 0,
            pages_scanned: 0,
        };
        let mut seen = HashSet::new();
        let mut featured = row.clone();
        featured["isFeatured"] = Value::Bool(true);
        let first = serde_json::json!({"data":{"tracks":[featured,row]},"meta":{"hasMore":true}});
        assert!(append_catalogue_page(&mut profile, &mut seen, &first).unwrap());
        assert_eq!(profile.tracks.len(), 1);
        assert_eq!(profile.tracks[0].tags, ["ambient", "piano"]);
        assert_eq!(profile.tracks[0].bpm, Some(120));
        let mut foreign = row.clone();
        foreign["producer"]["userId"] = 8.into();
        foreign["track"]["userId"] = 8.into();
        foreign["track"]["id"] = 2.into();
        let mut other = row.clone();
        other["track"]["id"] = 3.into();
        let last =
            serde_json::json!({"data":{"tracks":[row,foreign,other]},"meta":{"hasMore":false}});
        assert!(!append_catalogue_page(&mut profile, &mut seen, &last).unwrap());
        assert_eq!(profile.pages_scanned, 2);
        assert_eq!(profile.tracks.len(), 2);
        assert_eq!(profile.ads_rejected, 2);
        assert!(profile
            .tracks
            .iter()
            .all(|t| t.user_id == 7 && t.verified_profile));
        assert!(track_from_value(&row, "other", None).is_none());
    }

    #[tokio::test]
    async fn normalizes_direct_profile_links_without_a_search() {
        let client = new_client().unwrap();
        for input in [
            "artist",
            "@artist",
            "traktrain.com/artist",
            "https://www.traktrain.com/artist/?ref=home",
        ] {
            assert_eq!(profile_slug(&client, input).await.unwrap(), "artist");
        }
        for input in [
            "https://example.org/artist",
            "https://traktrain.com/t/bad",
            "/search",
        ] {
            assert!(profile_slug(&client, input).await.is_err());
        }
    }

    #[tokio::test]
    #[ignore = "live Traktrain smoke test"]
    async fn live_track_link_resolves_producer() {
        let client = new_client().unwrap();
        let slug = profile_slug(&client, "https://traktrain.com/t/1700324")
            .await
            .unwrap();
        assert_eq!(slug, "1realkingslime");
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
        eprintln!(
            "{} tracks on {} pages, {} rejected",
            profile.tracks.len(),
            profile.pages_scanned,
            profile.ads_rejected
        );
        assert!(!profile.tracks.is_empty());
        assert_eq!(
            profile
                .tracks
                .iter()
                .map(|t| t.id)
                .collect::<HashSet<_>>()
                .len(),
            profile.tracks.len()
        );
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
