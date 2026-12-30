import { useEffect, useState } from "react";
import { api, ApiError, money } from "./api";

const TOKEN_KEY = "roof.adminToken";

type Tab = "products" | "markets" | "publish" | "reports";

export function Admin() {
  const [token, setToken] = useState<string>(() => sessionStorage.getItem(TOKEN_KEY) ?? "");
  const [draft, setDraft] = useState<any>(null);
  const [tab, setTab] = useState<Tab>("products");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = async (t = token) => {
    try {
      setDraft(await api("/api/admin/draft", { token: t }));
      sessionStorage.setItem(TOKEN_KEY, t);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setDraft(null);
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };
  useEffect(() => {
    if (token) load();
  }, []);

  const edit = async (path: (string | number)[], value: unknown) => {
    try {
      const r = await api("/api/admin/draft/edits", { token, body: { op: "set", path, value } });
      setDraft({ ...draft, doc: r.document });
      setMsg({ kind: "ok", text: `Saved to the draft: ${path.join(" / ")}` });
    } catch (e) {
      const issues = (e as ApiError).body?.issues;
      setMsg({ kind: "error", text: issues?.length ? issues.map((i: any) => `${i.path}: ${i.message}`).join("; ") : (e as Error).message });
    }
  };

  if (!draft) {
    return (
      <form className="card narrow" onSubmit={(e) => { e.preventDefault(); load(token); }}>
        <h2>Price book admin</h2>
        <label>Admin token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} /></label>
        {msg && <p className="error">{msg.text}</p>}
        <button className="primary">Open</button>
      </form>
    );
  }
  return (
    <div className="admin">
      <div className="card">
        <div className="admin-head">
          <h2>Price book draft</h2>
          <span className="muted small">Started from version {draft.baseVersion}. Changes go live only when you publish.</span>
        </div>
        <div className="tabs">
          {(["products", "markets", "publish", "reports"] as Tab[]).map((t) => (
            <button key={t} className={t === tab ? "on" : ""} onClick={() => setTab(t)}>
              {{ products: "Products and margins", markets: "Markets and labor", publish: "Review and publish", reports: "Reports" }[t]}
            </button>
          ))}
        </div>
        {msg && <p className={msg.kind === "ok" ? "note" : "error"}>{msg.text}</p>}
      </div>
      {tab === "products" && <Products doc={draft.doc} edit={edit} />}
      {tab === "markets" && <Markets doc={draft.doc} edit={edit} />}
      {tab === "publish" && <Publish token={token} onPublished={() => load()} setMsg={setMsg} />}
      {tab === "reports" && <Reports token={token} />}
    </div>
  );
}

function DollarInput({ cents, onSave }: { cents: number; onSave: (cents: number) => void }) {
  const [v, setV] = useState((cents / 100).toFixed(2));
  useEffect(() => setV((cents / 100).toFixed(2)), [cents]);
  return (
    <input
      className="num"
      inputMode="decimal"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = Math.round(Number(v) * 100);
        if (Number.isFinite(n) && n !== cents) onSave(n);
      }}
    />
  );
}

function PctInput({ bps, onSave }: { bps: number; onSave: (bps: number) => void }) {
  const [v, setV] = useState((bps / 100).toString());
  useEffect(() => setV((bps / 100).toString()), [bps]);
  return (
    <input
      className="num"
      inputMode="decimal"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = Math.round(Number(v) * 100);
        if (Number.isFinite(n) && n !== bps) onSave(n);
      }}
    />
  );
}

function Products({ doc, edit }: { doc: any; edit: (p: (string | number)[], v: unknown) => void }) {
  return (
    <>
      <div className="card">
        <h3>Margins</h3>
        <table className="grid">
          <thead><tr><th>System</th><th>Gross margin %</th><th>Waste % (simple / moderate / complex)</th></tr></thead>
          <tbody>
            {doc.systems.map((s: any) => (
              <tr key={s.code}>
                <td>{s.name}</td>
                <td><PctInput bps={s.marginBps} onSave={(v) => edit(["systems", s.code, "marginBps"], v)} /></td>
                <td>{s.wasteTiersBps.map((w: number) => w / 100).join(" / ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h3>Roofing products</h3>
        <table className="grid">
          <thead><tr><th>Product</th><th>Unit cost</th><th>Sold in</th><th>Active</th></tr></thead>
          <tbody>
            {doc.products.map((p: any) => (
              <tr key={p.code}>
                <td>{p.name}<div className="muted small">{p.colors.length} colors, per {p.unit}</div></td>
                <td><DollarInput cents={p.unitCostCents} onSave={(v) => edit(["products", p.code, "unitCostCents"], v)} /></td>
                <td>
                  {doc.markets.map((m: any) => (
                    <label key={m.code} className="mini">
                      <input
                        type="checkbox"
                        checked={p.markets.length === 0 || p.markets.includes(m.code)}
                        onChange={(e) => {
                          const all = doc.markets.map((x: any) => x.code);
                          const cur: string[] = p.markets.length === 0 ? all : p.markets;
                          const next = e.target.checked ? [...cur, m.code] : cur.filter((x) => x !== m.code);
                          edit(["products", p.code, "markets"], next.length === all.length ? [] : next);
                        }}
                      />
                      {m.code}
                    </label>
                  ))}
                </td>
                <td><input type="checkbox" checked={p.active} onChange={(e) => edit(["products", p.code, "active"], e.target.checked)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h3>Underlayment and accessories</h3>
        <table className="grid">
          <thead><tr><th>Component</th><th>Counted from</th><th>Unit cost</th><th>Active</th></tr></thead>
          <tbody>
            {doc.components.map((c: any) => (
              <tr key={c.code}>
                <td>{c.name}<div className="muted small">{c.system}{c.manufacturer ? `, ${c.manufacturer}` : ""}{c.optional ? ", add-on" : ""}</div></td>
                <td className="small">{c.coveragePerUnit} {BASIS[c.basis]} per {singular(c.unitLabel)}</td>
                <td><DollarInput cents={c.unitCostCents} onSave={(v) => edit(["components", c.code, "unitCostCents"], v)} /></td>
                <td><input type="checkbox" checked={c.active} onChange={(e) => edit(["components", c.code, "active"], e.target.checked)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const BASIS: Record<string, string> = {
  roof_sq: "squares",
  eaves_rakes_lf: "ft of eaves and rakes",
  ridges_hips_lf: "ft of ridges and hips",
  eaves_lf: "ft of eaves",
  rakes_lf: "ft of rakes",
  ridges_lf: "ft of ridges",
  valleys_lf: "ft of valleys",
  wall_lf: "ft of wall flashing",
  pipe_boots: "pipe vents",
  per_job: "job",
};

function singular(s: string): string {
  return s === "each" ? "each" : s.replace(/(x|sh|ch)es$/, "$1").replace(/s$/, "");
}

const LABOR: [string, string[]][] = [
  ["Shingle install / sq", ["labor", "installPerSquareCents", "shingle"]],
  ["Metal install / sq", ["labor", "installPerSquareCents", "metal"]],
  ["Tear-off / sq / layer", ["labor", "tearOffPerLayerPerSquareCents"]],
  ["Steep 7-9/12 / sq", ["labor", "steepAdderPerSquareCents", "steep"]],
  ["Steep 10/12+ / sq", ["labor", "steepAdderPerSquareCents", "verySteep"]],
  ["Two-story / sq", ["labor", "storyAdderPerSquareCents", "two"]],
  ["Three-story / sq", ["labor", "storyAdderPerSquareCents", "threePlus"]],
  ["Decking / sheet", ["labor", "deckingPerSheetCents"]],
  ["Permit", ["permitFeeCents"]],
  ["Disposal / sq / layer", ["disposalPerSquarePerLayerCents"]],
  ["Minimum job", ["minimumJobCents"]],
];

function get(obj: any, path: string[]) {
  return path.reduce((o, k) => o[k], obj);
}

function Markets({ doc, edit }: { doc: any; edit: (p: (string | number)[], v: unknown) => void }) {
  return (
    <div className="markets">
      {doc.markets.map((m: any) => (
        <div className="card" key={m.code}>
          <div className="admin-head">
            <h3>{m.name}, {m.state}</h3>
            <label className="mini"><input type="checkbox" checked={m.active} onChange={(e) => edit(["markets", m.code, "active"], e.target.checked)} /> active</label>
          </div>
          <table className="grid compact">
            <tbody>
              {LABOR.map(([label, path]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td><DollarInput cents={get(m, path)} onSave={(v) => edit(["markets", m.code, ...path], v)} /></td>
                </tr>
              ))}
              <tr><td>Materials tax %</td><td><PctInput bps={m.materialsTaxBps} onSave={(v) => edit(["markets", m.code, "materialsTaxBps"], v)} /></td></tr>
              <tr><td>Freight %</td><td><PctInput bps={m.materialFreightBps} onSave={(v) => edit(["markets", m.code, "materialFreightBps"], v)} /></td></tr>
              <tr><td>Deposit %</td><td><PctInput bps={m.depositBps} onSave={(v) => edit(["markets", m.code, "depositBps"], v)} /></td></tr>
            </tbody>
          </table>
          <label className="small">ZIP codes ({m.zips.length})
            <textarea
              rows={2}
              defaultValue={m.zips.join(", ")}
              onBlur={(e) => {
                const zips = e.target.value.split(/[\s,]+/).filter(Boolean);
                if (zips.join() !== m.zips.join()) edit(["markets", m.code, "zips"], zips);
              }}
            />
          </label>
        </div>
      ))}
    </div>
  );
}

function Publish({ token, onPublished, setMsg }: { token: string; onPublished: () => void; setMsg: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [d, setD] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [note, setNote] = useState("");
  const load = async () => {
    setD(await api("/api/admin/draft/diff", { token }));
    setVersions(await api("/api/admin/price-books", { token }));
  };
  useEffect(() => {
    load();
  }, []);
  const publish = async () => {
    try {
      const r = await api("/api/admin/draft/publish", { token, body: { note } });
      setMsg({ kind: "ok", text: `Published version ${r.version}. New quotes use it now; saved and signed quotes keep their own version.` });
      setNote("");
      onPublished();
      load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };
  const show = (v: unknown) => (typeof v === "number" ? v.toLocaleString() : JSON.stringify(v));
  return (
    <>
      <div className="card">
        <h3>Changes since version {d?.baseVersion}</h3>
        {d && d.changes.length === 0 && <p className="muted">No changes in the draft.</p>}
        {d && d.changes.length > 0 && (
          <table className="grid">
            <thead><tr><th>Field</th><th>Published</th><th>Draft</th></tr></thead>
            <tbody>{d.changes.map((c: any) => <tr key={c.path}><td className="small">{c.path}</td><td>{show(c.from)}</td><td><b>{show(c.to)}</b></td></tr>)}</tbody>
          </table>
        )}
        <label>Publish note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed and why" /></label>
        <button className="primary" disabled={!d?.changes.length || !note.trim()} onClick={publish}>Publish</button>
      </div>
      <div className="card">
        <h3>Published versions</h3>
        <table className="grid">
          <thead><tr><th>Version</th><th>Note</th><th>By</th><th>When</th></tr></thead>
          <tbody>{versions.map((v) => <tr key={v.version}><td>{v.version}</td><td>{v.note}</td><td>{v.published_by}</td><td className="small">{new Date(v.published_at).toLocaleString()}</td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

function Reports({ token }: { token: string }) {
  const [acc, setAcc] = useState<any>(null);
  const [pipe, setPipe] = useState<any>(null);
  useEffect(() => {
    api("/api/admin/reports/measurement-accuracy", { token }).then(setAcc);
    api("/api/admin/reports/pipeline", { token }).then(setPipe);
  }, []);
  return (
    <>
      <div className="card">
        <h3>Instant measurement against the full report</h3>
        {acc && (
          <>
            <div className="stats">
              <div><b>{acc.jobs}</b><span>jobs with both</span></div>
              <div><b>{Math.round(acc.withinShare * 100)}%</b><span>within {acc.withinPct}%</span></div>
              <div><b>{acc.medianAbsErrorPct}%</b><span>median error</span></div>
              <div><b>{acc.misses.cutUpOrTrees} of {acc.misses.total}</b><span>misses on cut-up or tree-covered roofs</span></div>
            </div>
          </>
        )}
      </div>
      <div className="card">
        <h3>Contracts</h3>
        {pipe && (
          <table className="grid">
            <thead><tr><th>Status</th><th>Count</th><th>Value</th></tr></thead>
            <tbody>
              {pipe.contracts.length === 0 && <tr><td colSpan={3} className="muted">No contracts yet.</td></tr>}
              {pipe.contracts.map((c: any) => <tr key={c.status}><td>{c.status}</td><td>{c.n}</td><td>{money(c.cents, true)}</td></tr>)}
            </tbody>
          </table>
        )}
        <h3>Vendor sync failures</h3>
        {pipe && pipe.deadLetters.length === 0 && <p className="muted">None. Every queued vendor call has gone through.</p>}
        {pipe?.deadLetters.map((d: any) => <p className="warn" key={d.id}>{d.topic}: {d.last_error}</p>)}
      </div>
    </>
  );
}
