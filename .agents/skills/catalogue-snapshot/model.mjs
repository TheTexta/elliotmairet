export const publish = 1;
export const withdraw = 2;
export const versions = Array.from({ length: 12 }, (_, i) => i);
export const keys = ["photos", "with palettes"];

const writes = [
  ["withdraw A", withdraw, body => body | withdraw],
  ["publish C", publish, body => body | publish],
  ["replace B's palette (red)", 4, body => (body & 3) | 4],
  ["replace B's palette (blue)", 4, body => (body & 3) | 8],
];
const maxCommits = 3;

// Membership uses the low two bits; the remaining bits select B's ordered ranks.
export function catalogue(body) {
  const b = [["#bb0001", "#bb0002"], ["#bb0003", "#bb0004"], ["#bb0005", "#bb0006"]];
  return [
    ...(body & withdraw ? [] : [["A", ["#aa0001", "#aa0002"]]]),
    ["B", b[body >> 2]],
    ...(body & publish ? [["C", ["#cc0001", "#cc0002"]]] : []),
  ];
}

export function expectedBody(k, body) {
  return JSON.stringify(catalogue(body).map(([id, ranks]) => [id, k ? ranks : []]));
}

function history(node, action) {
  const path = [action];
  for (; node.parent; node = node.parent) path.push(node.action);
  return path.reverse();
}

function stateKey({ db, writes, cache, flights }) {
  return JSON.stringify([db, writes, cache, flights.map(flight => JSON.stringify(flight)).sort()]);
}

export function explore(projections, mode = "revision") {
  const initial = { db: [0], writes: [], cache: [{}, {}], flights: [] };
  const queue = [{ state: initial }];
  const seen = new Set([stateKey(initial)]);
  const covered = new Set();
  let edges = 0;

  for (const node of queue) {
    const { db, cache, flights } = node.state;
    const revision = db.length - 1;
    function step(action, updates) {
      const state = { ...node.state, ...updates };
      if (mode !== "stable-key") {
        // Obsolete keys are unreachable unless a lookup already sampled that revision.
        state.cache = state.cache.map((entries, k) => Object.fromEntries(
          Object.entries(entries).filter(([key]) => Number(key) === state.db.length - 1 ||
            state.flights.some(flight => flight.k === k && flight.phase === "lookup" && flight.key === Number(key))),
        ));
      }
      const id = stateKey(state);
      edges++;
      if (seen.has(id)) return;
      seen.add(id);
      queue.push({ state, action, parent: node });
    }

    for (const [name, kind, apply] of writes) {
      const count = node.state.writes.filter(write => write === kind).length;
      if (revision === maxCommits || count >= (kind === 4 ? 2 : 1)) continue;
      const body = apply(db[revision]);
      if (kind === 4 && count) covered.add(body === db[revision] ? "repeated write" : "competing writes");
      step(`commit: ${name}, r${revision + 1}`, {
        db: [...db, body], writes: [...node.state.writes, kind],
      });
    }

    if (flights.length < 2) {
      for (const [k, scope] of keys.entries()) {
        step(`begin ${scope} at r${revision}`, {
          flights: [...flights, { k, start: revision, attempt: 1, phase: mode === "direct" ? "direct" : "revision" }],
        });
      }
    }

    for (const [i, flight] of flights.entries()) {
      const { k, start, attempt, phase, key, sample } = flight;
      const scope = keys[k];
      const advance = (action, next) => step(action, { flights: flights.with(i, { k, start, attempt, ...next }) });
      const retry = (action, entries = cache) => {
        covered.add(attempt === 1 ? "mismatch and retry" : "second mismatch and fallback");
        step(action, {
          cache: entries,
          flights: flights.with(i, attempt === 1
            ? { k, start, attempt: 2, phase: "revision" }
            : { k, start, attempt, phase: "direct" }),
        });
      };
      const finish = (action, served, ranks, entries = cache) => {
        const actual = projections[k][db[served]][db[ranks]];
        const expected = expectedBody(k, db[served]);
        if (actual !== expected) {
          return history(node, `${action}: inconsistent body ${actual}; expected ${expected}`);
        }
        if (served < start) return history(node, `${action}: stale; lookup began at r${start}`);
        step(action, { cache: entries, flights: flights.filter((_, j) => j !== i) });
      };

      let violation;
      switch (phase) {
        case "revision": {
          const selected = mode === "stable-key" ? 0 : revision;
          advance(`select ${scope} key r${selected}`, { phase: "lookup", key: selected });
          break;
        }
        case "lookup": {
          const hit = cache[k][key];
          if (hit === undefined) advance(`miss ${scope} key r${key}`, { phase: "snapshot", key });
          else if (hit === null) {
            covered.add("mismatch marker hit");
            retry(`hit ${scope} mismatch marker at key r${key}`);
          }
          else {
            if (start > 0 && hit >= start) covered.add("post-commit cache hit");
            violation = finish(`hit ${scope} key r${key} → r${hit}`, hit, hit);
          }
          break;
        }
        case "snapshot":
          if (key === revision || mode === "stable-key" || mode === "unchecked") {
            advance(`sample ${scope} r${revision} for key r${key}`, { phase: "fill", key, sample: revision });
          } else {
            advance(`mismatch ${scope} key r${key} at r${revision}`, { phase: "changed", key });
          }
          break;
        case "changed":
          retry(`finish ${scope} mismatch at key r${key}`, cache.with(k, { ...cache[k], [key]: null }));
          break;
        case "fill": {
          const action = `fill ${scope} key r${key} from r${sample}`;
          if (mode !== "stable-key" && key !== sample) {
            violation = history(node, `${action}: revision and body disagree`);
            break;
          }
          if (sample < revision) covered.add("late fill after commit");
          if (sample < revision && cache[k][revision] === revision) covered.add("late fill after newer fill");
          violation = finish(action, sample, mode === "split" && k ? revision : sample,
            cache.with(k, { ...cache[k], [key]: sample }));
          break;
        }
        case "direct":
        case "retryDirect":
          advance(`sample ${scope} directly at r${revision}`, {
            phase: phase === "direct" ? "return" : "returnRetry", sample: revision,
          });
          break;
        case "return":
        case "returnRetry":
          if (sample < revision) {
            if (phase === "return") {
              covered.add("storage retry");
              advance(`reject replaced storage for ${scope}`, { phase: "retryDirect" });
            } else {
              covered.add("storage failure");
              step(`fail ${scope} after repeated replacement`, { flights: flights.filter((_, j) => j !== i) });
            }
          }
          covered.add("direct response");
          violation = finish(`return ${scope} directly from r${sample}`, sample, sample);
          break;
        default:
          throw new Error(`Unknown lookup phase: ${phase}`);
      }
      if (violation) return { violation };
    }
  }
  return { states: seen.size, edges, covered };
}
