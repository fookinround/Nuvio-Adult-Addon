import type { NormalizedMediaItem, NormalizedPerformer } from '../types/metadata';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG_WIDE = 'https://image.tmdb.org/t/p/w780';
const TMDB_IMG_POSTER = 'https://image.tmdb.org/t/p/w500';

// Verified TMDB company IDs for major adult feature movie studios
const ADULT_STUDIO_COMPANY_IDS = [
  '8552',   // Brazzers
  '97168',  // Vixen (US)
  '6112',   // Digital Playground
  '6463',   // Evil Angel
  '7840',   // Wicked (US)
  '63844',  // Blacked
  '103790', // Blacked Raw
  '120963', // Deeper
  '72478',  // Tushy
  '6671',   // Sweet Sinner
  '6122',   // New Sensations
  '6258',   // Dorcel
  '5979',   // Vivid Entertainment
  '6316',   // Naughty America
].join('|');

interface TmdbMovieRaw {
  id: number;
  title?: string;
  original_title?: string;
  overview?: string;
  release_date?: string;
  adult?: boolean;
  poster_path?: string | null;
  backdrop_path?: string | null;
  runtime?: number | null;
  production_companies?: Array<{ id: number; name: string }>;
  genres?: Array<{ id: number; name: string }>;
  credits?: {
    cast?: Array<{ id: number; name: string; gender?: number; profile_path?: string | null }>;
  };
}

function mapTmdbGender(gender?: number): string | undefined {
  if (gender === 1) return 'FEMALE';
  if (gender === 2) return 'MALE';
  if (gender === 3) return 'NON_BINARY';
  return undefined;
}

function normalizeTmdbMovie(raw: TmdbMovieRaw): NormalizedMediaItem {
  const backdrop = raw.backdrop_path ? `${TMDB_IMG_WIDE}${raw.backdrop_path}` : undefined;
  const posterImg = raw.poster_path ? `${TMDB_IMG_POSTER}${raw.poster_path}` : undefined;
  // Prefer widescreen backdrop for landscape cards, falling back to poster
  const poster = backdrop || posterImg;
  const background = backdrop || posterImg;

  const studio = raw.production_companies?.[0];
  const performers: NormalizedPerformer[] = (raw.credits?.cast || []).slice(0, 8).map((c) => ({
    id: String(c.id),
    source: 'tmdb',
    name: c.name,
    gender: mapTmdbGender(c.gender),
    image: c.profile_path ? `${TMDB_IMG_POSTER}${c.profile_path}` : undefined,
  }));

  return {
    id: String(raw.id),
    source: 'tmdb',
    kind: 'movie',
    title: raw.title || raw.original_title || 'Untitled Movie',
    description: raw.overview || undefined,
    date: raw.release_date ? raw.release_date.slice(0, 10) : undefined,
    durationSeconds: raw.runtime ? raw.runtime * 60 : undefined,
    poster,
    background,
    site: studio ? { id: String(studio.id), source: 'tmdb', name: studio.name } : undefined,
    performers,
    tags: (raw.genres || []).map((g) => g.name),
  };
}

export class TmdbClient {
  constructor(private readonly apiKey: string) {}

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private get isBearerToken(): boolean {
    // TMDB v4 Read Access Tokens are JWTs (long strings starting with eyJ...)
    return this.apiKey.length > 50 || this.apiKey.startsWith('eyJ');
  }

  private async request<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const url = new URL(`${TMDB_BASE}${path}`);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'NuvioAdultAddon/1.0',
    };

    if (this.isBearerToken) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    } else {
      url.searchParams.set('api_key', this.apiKey);
    }

    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    const res = await fetch(url.toString(), { headers });
    if (!res.ok) {
      throw new Error(`TMDB API ${res.status} for ${path}`);
    }
    return (await res.json()) as T;
  }

  async listAdultMovies(opts: { page?: number; q?: string } = {}): Promise<NormalizedMediaItem[]> {
    if (opts.q) {
      const data = await this.request<{ results?: TmdbMovieRaw[] }>('/search/movie', {
        query: opts.q,
        include_adult: 'true',
        page: opts.page ?? 1,
        language: 'en-US',
      });
      const all = data.results || [];
      const adultOnly = all.filter((m) => m.adult === true);
      const chosen = adultOnly.length > 0 ? adultOnly : all;
      return chosen.map(normalizeTmdbMovie);
    }

    const data = await this.request<{ results?: TmdbMovieRaw[] }>('/discover/movie', {
      include_adult: 'true',
      include_video: 'false',
      with_companies: ADULT_STUDIO_COMPANY_IDS,
      sort_by: 'popularity.desc',
      page: opts.page ?? 1,
      language: 'en-US',
    });
    const results = (data.results || []).filter(
      (m) => m.adult === true && (m.poster_path || m.backdrop_path)
    );
    return results.map(normalizeTmdbMovie);
  }

  async getMovie(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.request<TmdbMovieRaw>(`/movie/${encodeURIComponent(id)}`, {
        append_to_response: 'credits',
        language: 'en-US',
      });
      return normalizeTmdbMovie(data);
    } catch {
      return null;
    }
  }
}
