import { useEffect, useMemo, useRef, useState } from 'react';
import type { Rule, ScreenPick, Session } from '../../server/types.ts';
import { api } from './api';
import { MultiSelect, SingleSelect, type Option } from './Select';

const PRESETS: Record<string, [string, string] | null> = {
  'Any time': null,
  Morning: ['00:00', '11:59'],
  Afternoon: ['12:00', '15:59'],
  Evening: ['16:00', '19:59'],
  Night: ['20:00', '23:59'],
  Custom: null,
};

// Shown when a movie has no shows yet, so formats can still be picked in advance.
const BASELINE_FORMATS = ['IMAX', '4DX', 'ICE', 'ScreenX', 'MX4D', 'PXL', 'Dolby Cinema', 'Dolby Atmos', 'Recliners', '3D', '2D'];

interface City { slug: string; label: string; popular: boolean }
interface CatalogCinema { id: string; name: string; address: string; chain: string; movieIds: string[] }
interface CatalogMovie { id: string; slug: string; title: string }
interface Catalog { city: string; label: string; cinemas: CatalogCinema[]; movies: CatalogMovie[]; more: CatalogMovie[] }
interface FormatOptions { features: string[]; seen: string[]; screens: ScreenPick[]; observed: boolean }

/** The movie being watched. id/slug are null when the user typed a title District doesn't list yet. */
interface PickedMovie { id: string | null; slug: string | null; title: string }

interface TestResult {
  movie: { title: string; id: string } | null;
  candidates: { id: string; title: string; score?: number }[];
  perDate: { date: string; parsed: number; matched: number }[];
  notes: string[];
  matchCount: number;
  matches: Session[];
  sampleSessions: Session[];
}

interface Props {
  initial?: Rule;
  onSaved: () => void;
  onCancel: () => void;
}

const FEATURE = 'f:';
const SCREEN = 's:';
const screenKey = (p: ScreenPick) => `${SCREEN}${p.cinemaId}|${p.screen}`;

export function RuleForm({ initial, onSaved, onCancel }: Props) {
  const initialPreset =
    !initial?.timeFrom ? 'Any time' : Object.entries(PRESETS).find(([, v]) => v && v[0] === initial.timeFrom && v[1] === initial.timeTo)?.[0] ?? 'Custom';

  const [name, setName] = useState(initial?.name ?? '');
  const [city, setCity] = useState(initial?.city ?? 'bengaluru');
  const [cities, setCities] = useState<City[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [movie, setMovie] = useState<PickedMovie | null>(
    initial ? { id: initial.movieId, slug: initial.movieSlug, title: initial.movieTitle ?? initial.movieQuery } : null,
  );
  const [dates, setDates] = useState<string[]>(initial?.dates ?? []);
  const [dateInput, setDateInput] = useState('');
  const [theatreIds, setTheatreIds] = useState<string[]>(initial?.theatreIds ?? []);
  // Names of picked theatres, kept so chips still read well if the catalog is unavailable.
  const theatreNames = useRef<Map<string, string>>(new Map((initial?.theatreIds ?? []).map((id, i) => [id, initial?.theatres[i] ?? id])));
  const [formatValues, setFormatValues] = useState<string[]>([
    ...(initial?.formats ?? []).map((f) => FEATURE + f),
    ...(initial?.screens ?? []).map(screenKey),
  ]);
  const screenInfo = useRef<Map<string, ScreenPick>>(new Map((initial?.screens ?? []).map((p) => [screenKey(p), p])));
  const [formatOpts, setFormatOpts] = useState<FormatOptions | null>(null);
  const [formatsLoading, setFormatsLoading] = useState(false);

  const [preset, setPreset] = useState(initialPreset);
  const [timeFrom, setTimeFrom] = useState(initial?.timeFrom ?? '18:00');
  const [timeTo, setTimeTo] = useState(initial?.timeTo ?? '22:00');
  const [intervalMin, setIntervalMin] = useState(initial?.intervalMin ?? 2);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);

  // ----- data loading -----
  useEffect(() => {
    api<City[]>('/api/cities').then(setCities).catch(() => {});
  }, []);

  useEffect(() => {
    let live = true;
    setCatalogState('loading');
    setCatalogError(null);
    api<Catalog>(`/api/catalog?city=${encodeURIComponent(city)}`)
      .then((c) => {
        if (!live) return;
        setCatalog(c);
        setCatalogState('ready');
      })
      .catch((e: Error) => {
        if (!live) return;
        setCatalog(null);
        setCatalogState('error');
        setCatalogError(e.message);
      });
    return () => {
      live = false;
    };
  }, [city]);

  // Formats and screens come from the movie's real shows on the picked dates.
  useEffect(() => {
    if (!movie?.id || !movie.slug) {
      setFormatOpts(null);
      return;
    }
    let live = true;
    setFormatsLoading(true);
    const t = setTimeout(() => {
      const q = new URLSearchParams({ city, movieId: movie.id!, slug: movie.slug!, dates: dates.join(',') });
      api<FormatOptions>(`/api/formats?${q}`)
        .then((o) => live && setFormatOpts(o))
        .catch(() => live && setFormatOpts(null))
        .finally(() => live && setFormatsLoading(false));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [city, movie?.id, movie?.slug, dates.join(',')]);

  // ----- dropdown options -----
  const cityOptions: Option[] = useMemo(() => {
    const list = cities.length ? cities : [{ slug: city, label: city, popular: true }];
    return list.map((c) => ({ value: c.slug, label: c.label, group: c.popular ? 'Popular cities' : 'All cities' }));
  }, [cities, city]);

  const movieOptions: Option[] = useMemo(() => {
    if (!catalog) return [];
    return [
      ...catalog.movies.map((m) => ({ value: m.id, label: m.title, group: `Showing in ${catalog.label}` })),
      ...catalog.more.map((m) => ({ value: m.id, label: m.title, group: 'More on District (not on sale here yet)' })),
    ];
  }, [catalog]);

  const theatreOptions: Option[] = useMemo(() => {
    if (!catalog) return [];
    const showing = movie?.id ? `Showing ${movie.title}` : null;
    const opts = catalog.cinemas.map((c) => ({
      value: c.id,
      label: c.name.replace(new RegExp(`,\\s*${catalog.label}$`, 'i'), ''),
      hint: c.address.split(',').slice(0, 3).join(',').slice(0, 70),
      group: showing && movie?.id && c.movieIds.includes(movie.id) ? showing : c.chain || 'Other cinemas',
    }));
    // Cinemas already listing the movie first, then by chain.
    return opts.sort((a, b) => Number(b.group === showing) - Number(a.group === showing) || a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  }, [catalog, movie?.id, movie?.title]);

  const formatOptions: Option[] = useMemo(() => {
    const seen = new Set((formatOpts?.seen ?? []).map((f) => f.toLowerCase()));
    const features = formatOpts?.features ?? BASELINE_FORMATS;
    const opts: Option[] = features.map((f) => ({
      value: FEATURE + f,
      label: f,
      group: seen.has(f.toLowerCase()) ? 'Formats on these shows' : formatOpts?.observed ? 'Other formats' : 'Common formats',
    }));
    const screens = (formatOpts?.screens ?? []).filter((s) => !theatreIds.length || theatreIds.includes(s.cinemaId));
    for (const s of screens) {
      screenInfo.current.set(screenKey(s), s);
      opts.push({ value: screenKey(s), label: s.screen, hint: s.cinema.replace(/,\s*[^,]+$/, ''), group: 'Specific screens' });
    }
    // Keep earlier picks visible even if the current dates don't list them.
    for (const v of formatValues) {
      if (opts.some((o) => o.value === v)) continue;
      if (v.startsWith(SCREEN)) {
        const info = screenInfo.current.get(v);
        opts.push({ value: v, label: info?.screen ?? v.slice(2), hint: info?.cinema, group: 'Specific screens' });
      } else {
        opts.push({ value: v, label: v.slice(2), group: 'Your picks' });
      }
    }
    return opts;
  }, [formatOpts, theatreIds.join(','), formatValues.join(',')]);

  // ----- handlers -----
  const changeCity = (slug: string) => {
    if (slug === city) return;
    setCity(slug);
    // Cinema and screen ids belong to one city.
    setTheatreIds([]);
    theatreNames.current.clear();
    setFormatValues((vs) => vs.filter((v) => v.startsWith(FEATURE)));
    setTest(null);
  };

  const pickMovie = (o: Option) => {
    const m = catalog?.movies.find((x) => x.id === o.value) ?? catalog?.more.find((x) => x.id === o.value);
    if (m) setMovie({ id: m.id, slug: m.slug, title: m.title });
    setTest(null);
  };

  const movieInCity = Boolean(movie?.id && catalog?.movies.some((m) => m.id === movie.id));

  const changeTheatres = (ids: string[]) => {
    for (const id of ids) {
      const c = catalog?.cinemas.find((x) => x.id === id);
      if (c) theatreNames.current.set(id, c.name);
    }
    setTheatreIds(ids);
  };

  const addDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    setDates((ds) => (ds.includes(value) ? ds : [...ds, value].sort()));
    setDateInput('');
    setTest(null);
  };

  const payload = () => {
    const range: [string, string] | null = preset === 'Custom' ? [timeFrom, timeTo] : PRESETS[preset] ?? null;
    return {
      name,
      city,
      movieQuery: movie?.title ?? '',
      movieId: movie?.id ?? null,
      movieSlug: movie?.slug ?? null,
      movieTitle: movie?.id ? movie.title : null,
      dates,
      theatreIds,
      theatres: theatreIds.map((id) => theatreNames.current.get(id) ?? id),
      formats: formatValues.filter((v) => v.startsWith(FEATURE)).map((v) => v.slice(FEATURE.length)),
      screens: formatValues
        .filter((v) => v.startsWith(SCREEN))
        .map((v) => screenInfo.current.get(v))
        .filter((p): p is ScreenPick => Boolean(p)),
      intervalMin,
      timeFrom: range?.[0] || null,
      timeTo: range?.[1] || null,
    };
  };

  const runTest = async () => {
    setBusy('test');
    setError(null);
    try {
      setTest(await api<TestResult>('/api/test-scrape', { body: payload() }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      if (initial) await api(`/api/rules/${initial.id}`, { method: 'PUT', body: payload() });
      else await api('/api/rules', { body: payload() });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const cityLabel = catalog?.label ?? cityOptions.find((c) => c.value === city)?.label ?? city;
  const missing = [!movie?.title && 'a movie', dates.length === 0 && 'at least one date'].filter(Boolean) as string[];
  const ready = missing.length === 0;

  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2>{initial ? 'Edit watch rule' : 'New watch rule'}</h2>

      <div className="grid2">
        <div className="field">
          <label htmlFor="city">City</label>
          <SingleSelect
            id="city"
            options={cityOptions}
            value={city}
            valueLabel={cityLabel}
            placeholder="Choose a city"
            searchPlaceholder="Search cities"
            onChange={(o) => changeCity(o.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="label">Label (optional)</label>
          <input id="label" value={name} onChange={(e) => setName(e.target.value)} placeholder="Dune with the kids" />
        </div>
      </div>

      <div className="field">
        <label htmlFor="movie">Movie</label>
        <SingleSelect
          id="movie"
          options={movieOptions}
          value={movie?.id ?? null}
          valueLabel={movie ? (movie.id ? movie.title : `${movie.title} (not listed yet)`) : undefined}
          placeholder={catalogState === 'loading' ? 'Loading movies…' : 'Choose a movie'}
          searchPlaceholder="Search movies"
          loading={catalogState === 'loading'}
          emptyText={catalogState === 'error' ? `Could not load movies: ${catalogError}` : 'No movie found'}
          onChange={pickMovie}
          allowCustom={{ label: (t) => `Watch for “${t}” when it's listed` }}
          onCustom={(t) => {
            setMovie({ id: null, slug: null, title: t });
            setTest(null);
          }}
        />
        {movie?.id && catalogState === 'ready' && !movieInCity && (
          <span className="hint">Not on sale in {cityLabel} yet. You'll be alerted when shows open.</span>
        )}
        {movie && !movie.id && (
          <span className="hint">Not on District yet. It will be matched by name as soon as it appears.</span>
        )}
      </div>

      <div className="field">
        <span className="lbl">Dates</span>
        <div className="row">
          <input type="date" value={dateInput} onChange={(e) => addDate(e.target.value)} aria-label="Pick a date to add" />
          <span className="hint">Pick a date and it is added. Pick more for more days.</span>
        </div>
        <div className="chips">
          {dates.map((d) => (
            <span className="chip" key={d}>
              {d}
              <button type="button" aria-label={`Remove ${d}`} onClick={() => setDates(dates.filter((x) => x !== d))}>×</button>
            </span>
          ))}
          {!dates.length && <span className="muted">No dates picked yet</span>}
        </div>
      </div>

      <div className="grid2">
        <div className="field">
          <label htmlFor="theatres">Theatres</label>
          <MultiSelect
            id="theatres"
            options={theatreOptions}
            values={theatreIds}
            labelFor={(id) => (theatreNames.current.get(id) ?? theatreOptions.find((o) => o.value === id)?.label ?? id).replace(new RegExp(`,\\s*${cityLabel}$`, 'i'), '')}
            anyOption={{ label: `Any theatre in ${cityLabel}`, hint: 'Alert for any cinema in the city' }}
            placeholder={`Any theatre in ${cityLabel}`}
            searchPlaceholder="Search theatres"
            loading={catalogState === 'loading'}
            emptyText={catalogState === 'error' ? `Could not load theatres: ${catalogError}` : 'No theatre found'}
            onChange={changeTheatres}
          />
        </div>
        <div className="field">
          <label htmlFor="formats">Screen / format</label>
          <MultiSelect
            id="formats"
            options={formatOptions}
            values={formatValues}
            labelFor={(v) => {
              if (v.startsWith(SCREEN)) {
                const info = screenInfo.current.get(v);
                return info ? `${info.screen} · ${info.cinema.split(',')[0]}` : v.slice(2);
              }
              return v.slice(FEATURE.length);
            }}
            anyOption={{ label: 'Any format', hint: 'Alert when the movie opens in any format or screen, even ones not listed here' }}
            placeholder="Any format"
            searchPlaceholder="Search formats and screens"
            loading={formatsLoading}
            disabled={!movie}
            disabledText="Pick a movie first"
            emptyText="No format found"
            onChange={setFormatValues}
            allowCustom={{ label: (t) => `Add “${t}” as a format` }}
            onCustom={(t) => setFormatValues((vs) => (vs.includes(FEATURE + t) ? vs : [...vs, FEATURE + t]))}
          />
          {movie?.id && formatOpts && !formatOpts.observed && (
            <span className="hint">No shows listed yet, so common formats are offered. Specific screens appear once shows open.</span>
          )}
        </div>
      </div>

      <div className="grid2">
        <div className="field">
          <label htmlFor="window">Showtime window</label>
          <select id="window" value={preset} onChange={(e) => setPreset(e.target.value)}>
            {Object.keys(PRESETS).map((k) => <option key={k}>{k}</option>)}
          </select>
        </div>
        {preset !== 'Any time' && (
          <div className="row">
            <label className="inline">From
              <input type="time" value={preset === 'Custom' ? timeFrom : PRESETS[preset]?.[0] ?? timeFrom} disabled={preset !== 'Custom'} onChange={(e) => setTimeFrom(e.target.value)} />
            </label>
            <label className="inline">To
              <input type="time" value={preset === 'Custom' ? timeTo : PRESETS[preset]?.[1] ?? timeTo} disabled={preset !== 'Custom'} onChange={(e) => setTimeTo(e.target.value)} />
            </label>
          </div>
        )}
      </div>

      <div className="field">
        <label htmlFor="interval">Check every</label>
        <select id="interval" value={intervalMin} onChange={(e) => setIntervalMin(Number(e.target.value))}>
          <option value={1}>1 minute</option>
          <option value={2}>2 minutes</option>
          <option value={5}>5 minutes</option>
        </select>
        <span className="hint">Each check has ±20% random jitter.</span>
      </div>

      {error && <div className="error">{error}</div>}

      {!ready && <div className="hint">To continue, pick {missing.join(' and ')}.</div>}

      <div className="actions">
        <button type="button" className="ghost" onClick={runTest} disabled={!!busy || !ready}>
          {busy === 'test' ? 'Scraping…' : 'Test Scraper Now'}
        </button>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!!busy || !ready}>{busy === 'save' ? 'Saving…' : initial ? 'Save changes' : 'Start watching'}</button>
      </div>

      {test && <TestPanel result={test} />}
    </form>
  );
}

function TestPanel({ result }: { result: TestResult }) {
  return (
    <div className="test-panel">
      <h3>Scraper test</h3>
      {result.movie ? (
        <p>Watching <strong>{result.movie.title}</strong> <span className="muted">(MV{result.movie.id})</span></p>
      ) : (
        <p className="warn">No movie matched. Closest candidates:</p>
      )}
      {!result.movie && result.candidates.length > 0 && (
        <ul>{result.candidates.map((c) => <li key={c.id}>{c.title} <span className="muted">MV{c.id}</span></li>)}</ul>
      )}
      <ul>
        {result.perDate.map((d) => (
          <li key={d.date}>{d.date}: {d.parsed} show(s) listed, <strong>{d.matched}</strong> match your filters</li>
        ))}
      </ul>
      {result.notes.map((n) => <p className="warn" key={n}>{n}</p>)}
      {result.matchCount > 0 && <p className="ok">{result.matchCount} matching show(s) right now. Saving this rule will alert you immediately.</p>}
      {result.sampleSessions.length > 0 && (
        <details>
          <summary>All parsed shows ({result.sampleSessions.length} shown)</summary>
          <table>
            <thead><tr><th>Date</th><th>Time</th><th>Theatre</th><th>Screen / format</th><th>Seats</th></tr></thead>
            <tbody>
              {result.sampleSessions.map((s) => (
                <tr key={s.sessionId}>
                  <td>{s.date}</td><td>{s.timeText}</td><td>{s.cinema}</td>
                  <td>{s.screen} · {s.format}</td><td>{s.avail}/{s.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
