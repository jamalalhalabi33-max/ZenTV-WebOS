export type StalkerMediaType = 'itv' | 'vod' | 'series';

export type StalkerItemKind = 'channel' | 'movie' | 'show' | 'folder' | 'episode';

export type StbModel = 'MAG420' | 'MAG424' | 'MAG322' | 'MAG254' | 'MAG250';

export type PlayerEngine = 'web' | 'lg-hardware';

export type MatchSourceMode = 'default' | 'bein_ar';

export interface StbDeviceProfileInfo {
  model: StbModel;
  userAgent: string;
  xUserAgent: string;
  hwVersion: string;
  imageVersion: string;
  apiSignature: string;
  imageDescription: string;
}

export const STB_PROFILES: StbDeviceProfileInfo[] = [
  {
    model: 'MAG420',
    userAgent:
      'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG420 stbapp ver: 7 rev: 572 Safari/533.3',
    xUserAgent: 'Model: MAG420; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '220',
    apiSignature: '263',
    imageDescription:
      'ImageDescription: 2.20.05-420-Generic; ImageDate: Thu Nov 19 15:24:10 EET 2020; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Firmware: Generic; Vendor: Infomir; Player Engine version: 0x58c',
  },
  {
    model: 'MAG424',
    userAgent:
      'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG424 stbapp ver: 7 rev: 572 Safari/533.3',
    xUserAgent: 'Model: MAG424; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '220',
    apiSignature: '263',
    imageDescription:
      'ImageDescription: 2.20.05-424; ImageDate: Thu Nov 19 15:24:10 EET 2020; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x58c',
  },
  {
    model: 'MAG322',
    userAgent:
      'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG322 stbapp ver: 4 rev: 2721 Safari/533.3',
    xUserAgent: 'Model: MAG322; Link: WiFi',
    hwVersion: '1.16-BD-00',
    imageVersion: '218',
    apiSignature: '263',
    imageDescription:
      'ImageDescription: 0.2.18-r23-pub-322; ImageDate: Tue Oct 16 14:30:22 EEST 2018; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x566',
  },
  {
    model: 'MAG254',
    userAgent:
      'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2721 Mobile Safari/533.3',
    xUserAgent: 'Model: MAG254; Link: WiFi',
    hwVersion: '1.11-BD-00',
    imageVersion: '218',
    apiSignature: '262',
    imageDescription:
      'ImageDescription: 0.2.18-r23-pub-254; ImageDate: Tue Oct 16 14:30:22 EEST 2018; PORTAL version: 5.5.0; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566',
  },
  {
    model: 'MAG250',
    userAgent:
      'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
    xUserAgent: 'Model: MAG250; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '216',
    apiSignature: '262',
    imageDescription:
      'ImageDescription: 0.2.18-r14-pub-250; ImageDate: Fri May 20 16:40:28 EEST 2016; PORTAL version: 5.1.0; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x506',
  },
];

export interface StalkerPortal {
  id: string;
  name: string;
  portalUrl: string;
  endpointUrl: string | null;
  macAddress: string;
  serialNumber: string;
  deviceId: string;
  lastToken: string | null;
  stbModel?: StbModel;
  createdAt: number;
}

export interface StalkerCategory {
  id: string;
  title: string;
  alias?: string;
  censored?: boolean;
  mediaType: StalkerMediaType;
  isAllCategory?: boolean;
}

export interface StalkerMediaItem {
  id: string;
  portalId: string;
  mediaType: StalkerMediaType;
  kind: StalkerItemKind;
  name: string;
  number?: string;
  cmd: string;
  parentCmd?: string;
  logoUrl?: string | null;
  categoryId?: string;
  year?: string;
  rating?: string;
  description?: string;
  movieId?: string;
  seasonId?: string;
  seriesNumbers?: number[];
  seriesNumber?: number;
  hasFiles?: boolean;
  streamId?: string;
  containerExtension?: string;
}

export interface StalkerPageResult {
  items: StalkerMediaItem[];
  totalItems: number;
  page: number;
  hasMore: boolean;
}

export interface StalkerFavorite {
  id: string;
  portalId: string;
  portalName: string;
  mediaType: StalkerMediaType;
  item: StalkerMediaItem;
  createdAt: number;
}

export interface FavoriteCategory {
  id: string;
  portalId: string;
  portalName: string;
  mediaType: StalkerMediaType;
  categoryId: string;
  title: string;
  createdAt: number;
}

export interface AppSettings {
  playerEngine: PlayerEngine;
  stalkerhekEnabled: boolean;
  hlsModeEnabled: boolean;
  matchSourceMode: MatchSourceMode;
  beinFavoriteCategoryId: string;
  beinFavoriteCategoryName: string;
}

export interface ResolvedStreamInfo {
  sessionId?: string;
  playUrl: string;
  streamKind: 'hls' | 'mpegts' | 'file';
  upstreamUrl: string;
  usedStalkerhek: boolean;
  usedHlsMode: boolean;
  hlsStrategy?: string;
  headers?: Record<string, string>;
  portalToken?: string;
}

export type MatchStatus = 'live' | 'not_started' | 'coming_soon' | 'finished';

export interface SportMatch {
  id: string;
  externalMatchId: string;
  homeName: string;
  awayName: string;
  homeLogo: string;
  awayLogo: string;
  homeScore?: string | null;
  awayScore?: string | null;
  rawTimeText: string;
  startEpochMs: number;
  localTimeText: string;
  status: MatchStatus;
  watchUrl: string;
  channelLabel?: string;
  beinChannelNumber?: number | null;
  leagueName?: string;
}

export interface BeinScheduleEntry {
  homeName: string;
  awayName: string;
  channelNumber: number;
  startEpochMs: number;
  stopEpochMs: number;
  rawTitle?: string;
  leagueName?: string;
}

export interface MatchServer {
  name: string;
  streamUrl: string;
  playUrl?: string;
  fallbackUrls: string[];
  referer: string;
  origin: string;
  isHls: boolean;
}

export interface MatchStreamResult {
  sessionId?: string;
  servers: MatchServer[];
  watchUrl: string;
  embedUrl?: string | null;
  embedReferer?: string | null;
  errorMessage?: string | null;
}

