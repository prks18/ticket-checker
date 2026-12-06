export type Status = 'Watching' | 'Triggered' | 'Paused';

export interface Rule {
  id: number;
  name: string;
  city: string; // city key as used in District URLs, e.g. "bengaluru"
  movieQuery: string;
  movieId: string | null; // District content id, e.g. "207332"
  movieSlug: string | null; // e.g. "dune-part-three"
  movieTitle: string | null;
  dates: string[]; // YYYY-MM-DD
  theatres: string[]; // theatre names (display, and substring fallback when no ids)
  theatreIds: string[]; // District cinema ids picked from the dropdown, empty = any
  formats: string[]; // format/feature picks, e.g. "IMAX", "4DX", "2D"; empty = any
  screens: ScreenPick[]; // specific screens picked from the dropdown
  timeFrom: string | null; // "HH:MM" (inclusive)
  timeTo: string | null; // "HH:MM" (inclusive)
  intervalMin: number; // 1, 2 or 5
  status: Status;
  lastChecked: string | null;
  nextCheck: string | null;
  lastResult: string | null;
  matches: Session[];
  createdAt: string;
}

export interface ScreenPick {
  cinemaId: string;
  cinema: string;
  screen: string; // e.g. "AUDI 03"
}

export interface RuleInput {
  name?: string;
  city: string;
  movieQuery: string;
  // Set when the movie was picked from the dropdown; skips fuzzy lookup.
  movieId?: string | null;
  movieSlug?: string | null;
  movieTitle?: string | null;
  dates: string[];
  theatres?: string[];
  theatreIds?: string[];
  formats?: string[];
  screens?: ScreenPick[];
  timeFrom?: string | null;
  timeTo?: string | null;
  intervalMin?: number;
}

export interface Session {
  sessionId: string;
  cinema: string;
  cinemaAddress: string;
  cityKey: string;
  cinemaId: string; // District cinema id (matches the cinemas dropdown)
  date: string; // YYYY-MM-DD
  time: string; // "HH:MM" 24h, local
  timeText: string; // "07:10 PM"
  screen: string; // e.g. "AUDI 03"
  format: string; // e.g. "IMAX 2D"
  tags: string[]; // e.g. ["IMAX", "IMAX 2D", "English"]
  features: string[]; // normalised format features, e.g. ["IMAX"], ["4DX"], ["2D"]
  language: string;
  avail: number;
  total: number;
  minPrice: number | null;
  bookingUrl: string | null;
}

export interface LogEntry {
  id: number;
  ts: string;
  ruleId: number | null;
  level: 'info' | 'warn' | 'error' | 'match';
  message: string;
}
