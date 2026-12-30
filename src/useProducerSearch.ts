import { useEffect, useRef, useState } from "react";
import { searchArtists } from "./api";
import type { ArtistSuggestion } from "./types";

export function needsSearch(value: string) {
  return value.length >= 2 && !/^(?:https?:\/\/|(?:www\.)?traktrain\.com\/)/i.test(value);
}

interface Lookup {
  results: ArtistSuggestion[];
  error?: string;
}

export function useProducerSearch(openProfile: (input: string, searchError?: string) => void) {
  const [query, setValue] = useState("");
  const [suggestions, setSuggestions] = useState<ArtistSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const request = useRef<Promise<Lookup> | null>(null);
  const value = query.trim();

  function setQuery(next: string) {
    if (next.trim() !== value) {
      request.current = null;
      setSuggestions([]);
      setSearchError("");
      setSearching(needsSearch(next.trim()));
    }
    setValue(next);
  }

  // Enter can arrive before the debounce or while a search is in flight.
  function lookup() {
    if (request.current) return request.current;
    const pending = searchArtists(value).then(
      (results): Lookup => ({ results }),
      (error): Lookup => ({ results: [], error: String(error) })
    );
    request.current = pending;
    void pending.then(({ results, error }) => {
      if (request.current !== pending) return;
      setSearchError(error ?? "");
      setSuggestions(results);
      setSearching(false);
    });
    return pending;
  }

  useEffect(() => {
    if (!needsSearch(value)) return;
    const timer = window.setTimeout(lookup, 330);
    return () => window.clearTimeout(timer);
  }, [value]);

  async function submitSearch() {
    if (!value) return;
    if (!needsSearch(value)) return openProfile(value);
    const pending = lookup();
    const { results: [best], error } = await pending;
    if (request.current !== pending) return;
    if (error) openProfile(value, error);
    else openProfile(best && best.score >= 82 ? best.url : value);
  }

  return { query, setQuery, suggestions, searching, searchError, submitSearch };
}
