import type {
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';

interface StashImage {
  url: string;
  width?: number;
  height?: number;
}

interface StashStudioRaw {
  id: string;
  name: string;
  images?: StashImage[];
  parent?: { name: string } | null;
}

interface StashPerformerRaw {
  id: string;
  name: string;
  disambiguation?: string;
  aliases?: string[];
  gender?: string;
  country?: string;
  birth_date?: string;
  images?: StashImage[];
}

interface StashSceneRaw {
  id: string;
  title?: string;
  details?: string;
  release_date?: string;
  duration?: number;
  code?: string;
  images?: StashImage[];
  studio?: StashStudioRaw | null;
  performers?: Array<{ performer: StashPerformerRaw }>;
  tags?: Array<{ name: string }>;
}

function normalizeStashStudio(raw?: StashStudioRaw | null): NormalizedSite | undefined {
  if (!raw) return undefined;
  return {
    id: raw.id,
    source: 'stash',
    name: raw.name,
    logo: raw.images?.[0]?.url,
    network: raw.parent?.name,
  };
}

function normalizeStashPerformer(raw: StashPerformerRaw): NormalizedPerformer {
  return {
    id: raw.id,
    source: 'stash',
    name: raw.name,
    image: raw.images?.[0]?.url,
    aliases: raw.aliases,
    gender: raw.gender,
    country: raw.country,
    birthYear: raw.birth_date ? raw.birth_date.slice(0, 4) : undefined,
  };
}

function normalizeStashScene(raw: StashSceneRaw): NormalizedMediaItem {
  const poster = raw.images?.[0]?.url;
  const background = raw.images?.[1]?.url || poster;
  return {
    id: raw.id,
    source: 'stash',
    kind: 'scene',
    title: raw.title || 'Untitled Scene',
    description: raw.details || undefined,
    date: raw.release_date ? raw.release_date.slice(0, 10) : undefined,
    durationSeconds: raw.duration,
    poster,
    background,
    site: normalizeStashStudio(raw.studio),
    performers: (raw.performers || []).map((p) => normalizeStashPerformer(p.performer)),
    tags: (raw.tags || []).map((t) => t.name),
    code: raw.code || undefined,
  };
}

const SCENE_FIELDS = `
  id
  title
  details
  release_date
  duration
  code
  images { url width height }
  studio { id name images { url } parent { name } }
  performers { performer { id name aliases gender country birth_date images { url } } }
  tags { name }
`;

export class StashDbClient {
  constructor(
    private readonly endpoint: string,
    private readonly apiKey: string
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.endpoint && this.apiKey);
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ApiKey: this.apiKey,
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) {
      throw new Error(`StashDB GraphQL ${res.status}`);
    }
    const json = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (json.errors?.length) {
      throw new Error(`StashDB error: ${json.errors[0].message}`);
    }
    if (!json.data) {
      throw new Error('StashDB returned empty data');
    }
    return json.data;
  }

  async listScenes(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    studioId?: string;
    performerId?: string;
  } = {}): Promise<NormalizedMediaItem[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 25,
      sort: 'DATE',
      direction: 'DESC',
    };
    if (opts.q) input.text = opts.q;
    if (opts.studioId) input.studios = { value: [opts.studioId], modifier: 'INCLUDES' };
    if (opts.performerId) input.performers = { value: [opts.performerId], modifier: 'INCLUDES' };

    const data = await this.gql<{ queryScenes: { scenes: StashSceneRaw[] } }>(
      `query QueryScenes($input: SceneQueryInput!) {
        queryScenes(input: $input) { scenes { ${SCENE_FIELDS} } }
      }`,
      { input }
    );
    return (data.queryScenes?.scenes || []).map(normalizeStashScene);
  }

  async getScene(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.gql<{ findScene: StashSceneRaw | null }>(
        `query FindScene($id: ID!) { findScene(id: $id) { ${SCENE_FIELDS} } }`,
        { id }
      );
      return data.findScene ? normalizeStashScene(data.findScene) : null;
    } catch {
      return null;
    }
  }

  async listPerformers(opts: { page?: number; perPage?: number; q?: string } = {}): Promise<NormalizedPerformer[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 25,
    };
    if (opts.q) input.name = opts.q;

    const data = await this.gql<{ queryPerformers: { performers: StashPerformerRaw[] } }>(
      `query QueryPerformers($input: PerformerQueryInput!) {
        queryPerformers(input: $input) {
          performers { id name aliases gender country birth_date images { url } }
        }
      }`,
      { input }
    );
    return (data.queryPerformers?.performers || []).map(normalizeStashPerformer);
  }

  async getPerformer(id: string): Promise<NormalizedPerformer | null> {
    try {
      const data = await this.gql<{ findPerformer: StashPerformerRaw | null }>(
        `query FindPerformer($id: ID!) {
          findPerformer(id: $id) { id name aliases gender country birth_date images { url } }
        }`,
        { id }
      );
      return data.findPerformer ? normalizeStashPerformer(data.findPerformer) : null;
    } catch {
      return null;
    }
  }

  async listStudios(opts: { page?: number; perPage?: number; q?: string } = {}): Promise<NormalizedSite[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 25,
    };
    if (opts.q) input.name = opts.q;

    const data = await this.gql<{ queryStudios: { studios: StashStudioRaw[] } }>(
      `query QueryStudios($input: StudioQueryInput!) {
        queryStudios(input: $input) {
          studios { id name images { url } parent { name } }
        }
      }`,
      { input }
    );
    return (data.queryStudios?.studios || [])
      .map(normalizeStashStudio)
      .filter((s): s is NormalizedSite => Boolean(s));
  }

  async getStudio(id: string): Promise<NormalizedSite | null> {
    try {
      const data = await this.gql<{ findStudio: StashStudioRaw | null }>(
        `query FindStudio($id: ID!) {
          findStudio(id: $id) { id name images { url } parent { name } }
        }`,
        { id }
      );
      return normalizeStashStudio(data.findStudio) ?? null;
    } catch {
      return null;
    }
  }
}
