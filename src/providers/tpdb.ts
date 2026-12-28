import type {
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';

interface TpdbImageObj {
  full?: string;
  large?: string;
  medium?: string;
  small?: string;
}

interface TpdbSiteRaw {
  id?: string | number;
  uuid?: string;
  name?: string;
  logo?: string;
  favicon?: string;
  description?: string;
  url?: string;
  network?: { name?: string } | null;
}

interface TpdbPerformerRaw {
  id?: string | number;
  _id?: string | number;
  slug?: string;
  name?: string;
  image?: string;
  face?: string;
  bio?: string;
  aliases?: string[];
  extras?: {
    gender?: string;
    birthplace?: string;
    birthday?: string;
  };
  parent?: {
    id?: string | number;
    name?: string;
    image?: string;
    bio?: string;
  } | null;
}

interface TpdbSceneRaw {
  id?: string | number;
  _id?: string | number;
  title?: string;
  description?: string;
  date?: string;
  duration?: number;
  poster?: string;
  image?: string;
  background?: string | TpdbImageObj | null;
  background_back?: string | TpdbImageObj | null;
  site?: TpdbSiteRaw | null;
  performers?: TpdbPerformerRaw[];
  tags?: Array<{ name?: string } | string>;
  external_id?: string;
  sku?: string;
  trailer?: string;
}

function extractImageUrl(val?: string | TpdbImageObj | null): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val.trim() || undefined;
  return val.full || val.large || val.medium || val.small || undefined;
}

function normalizeSite(raw?: TpdbSiteRaw | null): NormalizedSite | undefined {
  if (!raw || !raw.name) return undefined;
  const id = String(raw.id ?? raw.uuid ?? raw.name);
  return {
    id,
    source: 'tpdb',
    name: raw.name,
    logo: raw.logo || raw.favicon || undefined,
    description: raw.description || undefined,
    url: raw.url || undefined,
    network: raw.network?.name || undefined,
  };
}

function normalizePerformer(raw: TpdbPerformerRaw): NormalizedPerformer {
  const parent = raw.parent;
  const id = String(raw._id ?? parent?.id ?? raw.id ?? raw.slug ?? raw.name ?? 'unknown');
  const name = parent?.name || raw.name || 'Unknown Performer';
  const image = parent?.image || raw.image || raw.face || undefined;
  const bio = parent?.bio || raw.bio || undefined;
  const birthYear = raw.extras?.birthday ? raw.extras.birthday.slice(0, 4) : undefined;
  return {
    id,
    source: 'tpdb',
    name,
    image,
    bio,
    aliases: raw.aliases,
    gender: raw.extras?.gender,
    country: raw.extras?.birthplace,
    birthYear,
  };
}

function normalizeMediaItem(
  raw: TpdbSceneRaw,
  kind: 'scene' | 'movie' | 'jav'
): NormalizedMediaItem {
  const id = String(raw.id || raw._id || '');
  const background =
    extractImageUrl(raw.background) ||
    extractImageUrl(raw.background_back) ||
    raw.image ||
    raw.poster ||
    undefined;
  const poster = raw.poster || raw.image || background;
  const tags = (raw.tags || [])
    .map((t) => (typeof t === 'string' ? t : t.name || ''))
    .filter(Boolean);

  return {
    id,
    source: 'tpdb',
    kind,
    title: raw.title || 'Untitled',
    description: raw.description || undefined,
    date: raw.date ? raw.date.slice(0, 10) : undefined,
    durationSeconds: typeof raw.duration === 'number' ? raw.duration : undefined,
    poster,
    background,
    site: normalizeSite(raw.site),
    performers: (raw.performers || []).map(normalizePerformer),
    tags,
    code: raw.sku || raw.external_id || undefined,
    trailer: raw.trailer || undefined,
  };
}

export class TpdbClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private async request<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'NuvioAdultAddon/1.0',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const res = await fetch(url.toString(), { headers });
    if (!res.ok) {
      throw new Error(`TPDB API ${res.status} for ${path}`);
    }
    return (await res.json()) as T;
  }

  async getFavourites(): Promise<{
    sites: string[];
    performers: string[];
    scenes: string[];
    movies: string[];
  }> {
    if (!this.isConfigured) return { sites: [], performers: [], scenes: [], movies: [] };
    try {
      const res = await this.request<{
        data?: {
          site?: Array<number | string>;
          performer?: Array<number | string>;
          scene?: Array<number | string>;
          movie?: Array<number | string>;
        };
      }>('/favourites');
      const d = res.data || {};
      return {
        sites: Array.isArray(d.site) ? d.site.map(String) : [],
        performers: Array.isArray(d.performer) ? d.performer.map(String) : [],
        scenes: Array.isArray(d.scene) ? d.scene.map(String) : [],
        movies: Array.isArray(d.movie) ? d.movie.map(String) : [],
      };
    } catch {
      return { sites: [], performers: [], scenes: [], movies: [] };
    }
  }

  async resolvePerformerNumericId(idOrUuid: string): Promise<string | undefined> {
    if (/^\d+$/.test(idOrUuid)) return idOrUuid;
    try {
      const data = await this.request<{ data?: TpdbPerformerRaw }>(
        `/performers/${encodeURIComponent(idOrUuid)}`
      );
      if (data.data?._id !== undefined) return String(data.data._id);
      if (data.data?.id !== undefined) return String(data.data.id);
    } catch {
      // Ignore
    }
    return idOrUuid;
  }

  async listScenes(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    siteId?: string;
    performerId?: string;
    orderBy?: string;
  } = {}): Promise<NormalizedMediaItem[]> {
    const [numericSiteId, numericPerformerId] = await Promise.all([
      opts.siteId ? this.resolveSiteNumericId(opts.siteId) : Promise.resolve(undefined),
      opts.performerId ? this.resolvePerformerNumericId(opts.performerId) : Promise.resolve(undefined),
    ]);
    const data = await this.request<{ data?: TpdbSceneRaw[] }>('/scenes', {
      page: opts.page ?? 1,
      per_page: Math.min(25, opts.perPage ?? 25),
      q: opts.q,
      site_id: numericSiteId,
      performer_id: numericPerformerId,
    });
    return (data.data || []).map((item) => normalizeMediaItem(item, 'scene'));
  }

  /**
   * Uses ThePornDB's server-side release filename parser (`/scenes?parse=...`)
   * to resolve exact scene metadata & artwork from torrent/Usenet filenames.
   */
  async parseScene(rawFilename: string): Promise<NormalizedMediaItem | null> {
    const cleaned = rawFilename.trim();
    if (cleaned.length < 4) return null;
    try {
      const data = await this.request<{ data?: TpdbSceneRaw[] }>('/scenes', {
        parse: cleaned,
        limit: 3,
      });
      const first = (data.data || []).find((item) => Boolean(item.poster || item.background));
      return first ? normalizeMediaItem(first, 'scene') : null;
    } catch {
      return null;
    }
  }

  async getScene(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.request<{ data?: TpdbSceneRaw }>(`/scenes/${encodeURIComponent(id)}`);
      return data.data ? normalizeMediaItem(data.data, 'scene') : null;
    } catch {
      return null;
    }
  }

  private static readonly KNOWN_SITE_NUMERIC_IDS: Record<string, string> = {
    '232e60de-089f-45e6-a6b2-403cac81e04f': '6485', // Score
    '0fd24d62-7643-41d7-84c7-8ff8b90b6286': '8188', // Lacey Starr Productions
    '4cc7db05-d56d-441b-80e9-1ebc34ec8821': '4532', // Older Women
    '531cfa3c-6974-4058-8b0f-3755840fdcc9': '7746', // Mature XXX
    '5c62afb6-a310-4608-81bf-1eebe24d17cc': '2202', // Porn Mega Load
    'a900a8eb-31c2-42af-9aab-244216184eaa': '6100', // Mature NL
    'ff79d852-aa7d-4f6b-bbca-eaca092fa476': '9094', // Pure Play Media
    '02c866cd-f1b7-4c56-83f9-b97e12b30dcc': '8061', // onlytaboo Studio
  };

  async resolveSiteNumericId(idOrUuid: string): Promise<string | undefined> {
    if (/^\d+$/.test(idOrUuid)) return idOrUuid;
    const known = TpdbClient.KNOWN_SITE_NUMERIC_IDS[idOrUuid.toLowerCase()];
    if (known) return known;
    try {
      const data = await this.request<{ data?: TpdbSiteRaw }>(
        `/sites/${encodeURIComponent(idOrUuid)}`
      );
      if (data.data?.id !== undefined) return String(data.data.id);
    } catch {
      // Ignore
    }
    return undefined;
  }

  async listMovies(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    siteId?: string;
    performerId?: string;
  } = {}): Promise<NormalizedMediaItem[]> {
    const [numericSiteId, numericPerformerId] = await Promise.all([
      opts.siteId ? this.resolveSiteNumericId(opts.siteId) : Promise.resolve(undefined),
      opts.performerId ? this.resolvePerformerNumericId(opts.performerId) : Promise.resolve(undefined),
    ]);
    const data = await this.request<{ data?: TpdbSceneRaw[] }>('/movies', {
      page: opts.page ?? 1,
      per_page: Math.min(25, opts.perPage ?? 25),
      q: opts.q,
      site_id: numericSiteId,
      performer_id: numericPerformerId,
    });
    return (data.data || []).map((item) => normalizeMediaItem(item, 'movie'));
  }

  async getMovie(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.request<{ data?: TpdbSceneRaw }>(`/movies/${encodeURIComponent(id)}`);
      return data.data ? normalizeMediaItem(data.data, 'movie') : null;
    } catch {
      return null;
    }
  }

  async listJav(opts: { page?: number; perPage?: number; q?: string } = {}): Promise<NormalizedMediaItem[]> {
    const data = await this.request<{ data?: TpdbSceneRaw[] }>('/jav', {
      page: opts.page ?? 1,
      per_page: Math.min(25, opts.perPage ?? 25),
      q: opts.q,
    });
    return (data.data || []).map((item) => normalizeMediaItem(item, 'jav'));
  }

  async getJav(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.request<{ data?: TpdbSceneRaw }>(`/jav/${encodeURIComponent(id)}`);
      return data.data ? normalizeMediaItem(data.data, 'jav') : null;
    } catch {
      return null;
    }
  }

  async listPerformers(opts: { page?: number; perPage?: number; q?: string } = {}): Promise<NormalizedPerformer[]> {
    const data = await this.request<{ data?: TpdbPerformerRaw[] }>('/performers', {
      page: opts.page ?? 1,
      per_page: Math.min(25, opts.perPage ?? 25),
      q: opts.q,
    });
    return (data.data || []).map(normalizePerformer);
  }

  async getPerformer(id: string): Promise<NormalizedPerformer | null> {
    try {
      const data = await this.request<{ data?: TpdbPerformerRaw }>(
        `/performers/${encodeURIComponent(id)}`
      );
      return data.data ? normalizePerformer(data.data) : null;
    } catch {
      return null;
    }
  }

  async listSites(opts: { page?: number; perPage?: number; q?: string } = {}): Promise<NormalizedSite[]> {
    const data = await this.request<{ data?: TpdbSiteRaw[] }>('/sites', {
      page: opts.page ?? 1,
      per_page: Math.min(25, opts.perPage ?? 25),
      q: opts.q,
    });
    return (data.data || [])
      .map((s) => normalizeSite(s))
      .filter((s): s is NormalizedSite => Boolean(s));
  }

  async getSite(id: string): Promise<NormalizedSite | null> {
    try {
      const data = await this.request<{ data?: TpdbSiteRaw }>(`/sites/${encodeURIComponent(id)}`);
      return normalizeSite(data.data) ?? null;
    } catch {
      return null;
    }
  }

  async getPerformerSite(id: string): Promise<Record<string, unknown> | null> {
    try {
      const data = await this.request<{ data?: Record<string, unknown> }>(
        `/performer-sites/${encodeURIComponent(id)}`
      );
      return data.data ?? null;
    } catch {
      return null;
    }
  }
}
