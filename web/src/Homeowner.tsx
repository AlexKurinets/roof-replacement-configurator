import { type FormEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { api, ApiError, money, type Quote, type Selections } from "./api";

const LEAD_KEY = "roof.leadId";

function useLeadId(): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(() => localStorage.getItem(LEAD_KEY));
  return [id, (v) => {
    if (v) localStorage.setItem(LEAD_KEY, v);
    else localStorage.removeItem(LEAD_KEY);
    setId(v);
  }];
}

function utmFromUrl(): Record<string, string> {
  const out: Record<string, string> = {};
  new URLSearchParams(location.search).forEach((v, k) => {
    if (k.startsWith("utm_")) out[k] = v;
  });
  return out;
}

function Steps({ at }: { at: number }) {
  const names = ["Your home", "Roof questions", "Build your roof", "Sign and deposit"];
  return (
    <ol className="steps">
      {names.map((n, i) => (
        <li key={n} className={i === at ? "on" : i < at ? "done" : ""}>
          <span>{i + 1}</span>
          {n}
        </li>
      ))}
    </ol>
  );
}

export function Homeowner({ resumeSelections }: { resumeSelections?: Selections | null }) {
  const [leadId, setLeadId] = useLeadId();
  const [lead, setLead] = useState<any>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!leadId) return;
    let stop = false;
    const load = async () => {
      try {
        const l = await api(`/api/leads/${leadId}`);
        if (stop) return;
        setLead(l);
        if (l.measurement.status === "pending") setTimeout(load, 1500);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setLeadId(null);
      }
    };
    load();
    return () => {
      stop = true;
    };
  }, [leadId]);

  if (!leadId || !lead) return <AddressStep onLead={(l) => { setLead(l); setLeadId(l.id); }} err={err} setErr={setErr} />;
  if (!lead.serviceable) {
    return (
      <div className="card narrow">
        <h2>We don't cover {lead.address.city} yet</h2>
        <p>Thanks, {lead.firstName}. We've passed your details to our team, and someone will let you know when we start working in your area.</p>
        <button className="link" onClick={() => setLeadId(null)}>Use a different address</button>
      </div>
    );
  }
  if (!lead.answers) return <QuestionsStep lead={lead} onDone={(answers) => setLead({ ...lead, answers })} />;
  return <Configure lead={lead} initial={resumeSelections ?? null} onReset={() => setLeadId(null)} onEditAnswers={() => setLead({ ...lead, answers: null })} />;
}

function AddressStep({ onLead, err, setErr }: { onLead: (l: any) => void; err: string; setErr: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setErr("");
    try {
      const body = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v).trim()]));
      onLead(await api("/api/leads", { body: { ...body, consent: f.get("consent") === "on", utm: utmFromUrl() } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Steps at={0} />
      <form className="card narrow" onSubmit={submit}>
        <h2>Price a new roof for your home</h2>
        <p className="muted">We measure your roof from aerial imagery while you answer a few questions, then price every option live.</p>
        <label>Street address<input name="street" required autoComplete="address-line1" placeholder="41 Larkspur Bend" /></label>
        <div className="row3">
          <label>City<input name="city" required autoComplete="address-level2" placeholder="Calloway Springs" /></label>
          <label>State<input name="state" required defaultValue="TX" maxLength={2} /></label>
          <label>ZIP<input name="zip" required inputMode="numeric" pattern="\d{5}" placeholder="00012" /></label>
        </div>
        <div className="row2">
          <label>First name<input name="firstName" required autoComplete="given-name" /></label>
          <label>Last name<input name="lastName" required autoComplete="family-name" /></label>
        </div>
        <div className="row2">
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Mobile<input name="phone" type="tel" required autoComplete="tel" placeholder="512-555-0142" /></label>
        </div>
        <label className="check"><input type="checkbox" name="consent" required /> You can text, call or email me about this quote.</label>
        {err && <p className="error">{err}</p>}
        <button className="primary" disabled={busy}>{busy ? "Checking the address..." : "Measure my roof"}</button>
      </form>
    </>
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div>
        {options.map(([v, text]) => (
          <button type="button" key={String(v)} className={v === value ? "on" : ""} onClick={() => onChange(v)}>{text}</button>
        ))}
      </div>
    </fieldset>
  );
}

function QuestionsStep({ lead, onDone }: { lead: any; onDone: (answers: any) => void }) {
  const [a, setA] = useState({
    layersToRemove: 1,
    roofShape: "hip",
    steepSections: "none",
    softSpots: "none",
    pipeBoots: 3,
    skylights: 0,
    chimneys: 0,
    pitchGuess: "medium",
    stories: lead.property?.stories ?? 1,
  });
  const [err, setErr] = useState("");
  const set = (k: string) => (v: any) => setA({ ...a, [k]: v });
  const m = lead.measurement;
  const save = async () => {
    try {
      onDone(await api(`/api/leads/${lead.id}/answers`, { method: "PUT", body: a }));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <>
      <Steps at={1} />
      <div className="card narrow">
        <div className={`measure ${m.status}`}>
          {m.status === "pending" && <><span className="spinner" /> Measuring {lead.address.street} from aerial imagery...</>}
          {m.status === "ready" && <>Roof measured: about <b>{Math.round(m.squares)} squares</b> ({Math.round(m.squares * 100).toLocaleString()} sq ft) at a {m.pitchRise}/12 main pitch.</>}
          {(m.status === "no_result" || m.status === "failed") && <>We couldn't measure this roof from imagery, so we'll estimate it from the property record and your answers. The estimate is checked by a full report after your deposit.</>}
        </div>
        <h2>A few questions about the roof</h2>
        <Choice label="Roof shape" value={a.roofShape} options={[["gable", "Gable (two slopes)"], ["hip", "Hip (four slopes)"], ["cut_up", "Many sections"]]} onChange={set("roofShape")} />
        <Choice label="Sections steeper than the main roof?" value={a.steepSections} options={[["none", "None"], ["some", "Some"], ["most", "Most"]]} onChange={set("steepSections")} />
        <Choice label="Layers of shingles to remove" value={a.layersToRemove} options={[[1, "One"], [2, "Two"], [3, "Three"]]} onChange={set("layersToRemove")} />
        <Choice label="Soft or sagging spots in the roof deck?" value={a.softSpots} options={[["none", "None that I know of"], ["some", "A few"], ["many", "Several"]]} onChange={set("softSpots")} />
        <Choice label="Stories" value={a.stories} options={[[1, "One"], [2, "Two"], [3, "Three"]]} onChange={set("stories")} />
        {(m.status === "no_result" || m.status === "failed") && (
          <Choice label="How steep is the roof?" value={a.pitchGuess} options={[["low", "Low, easy to walk"], ["medium", "Medium"], ["steep", "Steep"]]} onChange={set("pitchGuess")} />
        )}
        <div className="row3">
          <label>Pipe vents<input type="number" min={0} max={20} value={a.pipeBoots} onChange={(e) => set("pipeBoots")(Number(e.target.value))} /></label>
          <label>Skylights<input type="number" min={0} max={10} value={a.skylights} onChange={(e) => set("skylights")(Number(e.target.value))} /></label>
          <label>Chimneys<input type="number" min={0} max={5} value={a.chimneys} onChange={(e) => set("chimneys")(Number(e.target.value))} /></label>
        </div>
        {err && <p className="error">{err}</p>}
        <button className="primary" disabled={m.status === "pending"} onClick={save}>
          {m.status === "pending" ? "Waiting for the measurement..." : "See my prices"}
        </button>
      </div>
    </>
  );
}

function firstSelections(cat: any, system: "shingle" | "metal"): Selections {
  const s = cat.systems.find((x: any) => x.code === system);
  const p = s.products[0];
  return {
    system,
    productCode: p.code,
    colorCode: p.colors[0].code,
    underlaymentCode: s.underlayments.find((u: any) => u.manufacturer === null)?.code ?? s.underlayments[0].code,
    accessories: [],
    warrantyCode: s.warranties.find((w: any) => w.manufacturer === p.manufacturer)?.code,
  };
}

function Configure({ lead, initial, onReset, onEditAnswers }: { lead: any; initial: Selections | null; onReset: () => void; onEditAnswers: () => void }) {
  const [cat, setCat] = useState<any>(null);
  const [sel, setSel] = useState<Selections | null>(initial);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState<any[]>([]);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    api(`/api/leads/${lead.id}/catalog`).then((c) => {
      setCat(c);
      setSel((s) => s ?? firstSelections(c, "shingle"));
    });
    api(`/api/leads/${lead.id}/configurations`).then(setSaved);
  }, [lead.id]);

  useEffect(() => {
    if (!sel) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      try {
        setQuote(await api(`/api/leads/${lead.id}/quotes`, { body: sel }));
        setErr("");
      } catch (e) {
        setErr((e as Error).message);
      }
    }, 200);
  }, [sel, lead.id]);

  if (!cat || !sel) return <div className="card narrow">Loading your options...</div>;
  const system = cat.systems.find((s: any) => s.code === sel.system);
  const product = system.products.find((p: any) => p.code === sel.productCode) ?? system.products[0];
  const pick = (patch: Partial<Selections>) => setSel({ ...sel, ...patch });
  const pickProduct = (p: any) => {
    const sameMaker = p.manufacturer === product.manufacturer;
    pick({
      productCode: p.code,
      colorCode: p.colors.some((c: any) => c.code === sel.colorCode) ? sel.colorCode : p.colors[0].code,
      warrantyCode: sameMaker ? sel.warrantyCode : system.warranties.find((w: any) => w.manufacturer === p.manufacturer).code,
      underlaymentCode: sameMaker ? sel.underlaymentCode : (system.underlayments.find((u: any) => u.manufacturer === null) ?? system.underlayments[0]).code,
    });
  };

  const brandOnly = system.warranties.find((w: any) => w.code === sel.warrantyCode)?.requiresBrandKinds.includes("underlayment");
  // A system warranty that needs the maker's underlayment switches to it here, so the screen shows what is priced.
  const pickWarranty = (w: any) => {
    const brandUnder = system.underlayments.find((u: any) => u.manufacturer === product.manufacturer);
    const needs = w.requiresBrandKinds.includes("underlayment") && brandUnder;
    pick({ warrantyCode: w.code, ...(needs ? { underlaymentCode: brandUnder.code } : {}) });
  };

  const save = async () => {
    const name = `${product.name.replace(/^\w+ /, "")}, ${product.colors.find((c: any) => c.code === sel.colorCode)?.name}`;
    try {
      await api(`/api/leads/${lead.id}/configurations`, { body: { name, selections: sel } });
      setSaved(await api(`/api/leads/${lead.id}/configurations`));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <>
      <Steps at={2} />
      <div className="layout">
        <div className="options">
          <div className="card">
            <div className="tabs">
              {cat.systems.map((s: any) => (
                <button key={s.code} className={s.code === sel.system ? "on" : ""} onClick={() => setSel(firstSelections(cat, s.code))}>{s.name}</button>
              ))}
            </div>
            <h3>Product</h3>
            <div className="products">
              {system.products.map((p: any) => (
                <button key={p.code} className={`product ${p.code === sel.productCode ? "on" : ""}`} onClick={() => pickProduct(p)}>
                  <small>{p.manufacturerName}</small>
                  {p.name.replace(/^\w+ /, "")}
                </button>
              ))}
            </div>
            <h3>Color: {product.colors.find((c: any) => c.code === sel.colorCode)?.name}</h3>
            <div className="swatches">
              {product.colors.map((c: any) => (
                <button key={c.code} title={c.name} aria-label={c.name} className={c.code === sel.colorCode ? "on" : ""} style={{ background: c.hex }} onClick={() => pick({ colorCode: c.code })} />
              ))}
            </div>
            <h3>Underlayment</h3>
            {system.underlayments.filter((u: any) => u.manufacturer === null || u.manufacturer === product.manufacturer).map((u: any) => (
              <label className={`radio ${brandOnly && u.manufacturer !== product.manufacturer ? "muted" : ""}`} key={u.code}>
                <input
                  type="radio"
                  checked={sel.underlaymentCode === u.code}
                  disabled={brandOnly && u.manufacturer !== product.manufacturer}
                  onChange={() => pick({ underlaymentCode: u.code })}
                />{" "}
                {u.name}
                {brandOnly && u.manufacturer !== product.manufacturer && <small> (not with this warranty)</small>}
              </label>
            ))}
            <h3>Add-ons</h3>
            {system.accessories.map((a: any) => (
              <label className="radio" key={a.code}>
                <input
                  type="checkbox"
                  checked={sel.accessories.includes(a.code)}
                  onChange={(e) => pick({ accessories: e.target.checked ? [...sel.accessories, a.code] : sel.accessories.filter((x) => x !== a.code) })}
                />{" "}
                {a.name}
              </label>
            ))}
            <h3>Warranty</h3>
            {system.warranties.filter((w: any) => w.manufacturer === product.manufacturer).map((w: any) => (
              <label className="radio" key={w.code}>
                <input type="radio" checked={sel.warrantyCode === w.code} onChange={() => pickWarranty(w)} /> {w.name}
                <small className="muted"> {w.materialYears}-year materials, {w.workmanshipYears}-year workmanship</small>
              </label>
            ))}
          </div>
          <Preview leadId={lead.id} sel={sel} />
        </div>
        <aside className="price">
          <div className="card sticky">
            <div className="muted small">{lead.address.street}, {lead.address.city}</div>
            {quote ? (
              <>
                <div className="total">{money(quote.totalCents, true)}</div>
                <div className="muted small">{quote.roof.squares} squares, {quote.roof.predominantPitch}/12 pitch, {quote.roof.wasteBps / 100}% waste. Deposit {money(quote.depositCents, true)}.</div>
                <table className="groups">
                  <tbody>
                    {quote.groups.map((g) => <tr key={g.group}><td>{g.group}</td><td>{money(g.priceCents, true)}</td></tr>)}
                  </tbody>
                </table>
                {quote.adjustments.map((a) => <p className="note" key={a}>{a}.</p>)}
                {quote.needsReview.map((a) => <p className="warn" key={a}>{a}.</p>)}
                <div className="muted small">
                  {quote.decking.includedSheets > 0 ? `Includes ${quote.decking.includedSheets} sheets of decking. ` : ""}
                  Rotten decking found during tear-off is replaced at {money(quote.decking.perSheetCents)} a sheet. Price book v{quote.priceBookVersion}.
                </div>
              </>
            ) : <div className="total muted">...</div>}
            {err && <p className="error">{err}</p>}
            <button className="primary" onClick={save} disabled={!quote}>Save this roof</button>
            <div className="links">
              <button className="link" onClick={onEditAnswers}>Change my answers</button>
              <button className="link" onClick={onReset}>Start over</button>
            </div>
          </div>
          {saved.length > 0 && <Saved saved={saved} />}
        </aside>
      </div>
      {quote && (
        <div className="mobile-total">
          <div>
            <b>{money(quote.totalCents, true)}</b>
            <span>deposit {money(quote.depositCents, true)}</span>
          </div>
          <button onClick={() => document.querySelector(".price")?.scrollIntoView({ behavior: "smooth" })}>See breakdown</button>
        </div>
      )}
    </>
  );
}

function Saved({ saved }: { saved: any[] }) {
  const [err, setErr] = useState("");
  const checkout = async (id: string) => {
    try {
      const r = await api(`/api/configurations/${id}/checkout`, { body: {} });
      location.href = r.signingUrl;
    } catch (e) {
      if (e instanceof ApiError && e.code === "checkout_started") location.hash = `#/contract/${e.body.details.contractId}`;
      else setErr((e as Error).message);
    }
  };
  const finance = async (id: string) => {
    try {
      location.href = (await api(`/api/configurations/${id}/financing`, { body: {} })).url;
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="card">
      <h3>Saved roofs</h3>
      {saved.map((c) => (
        <div className="saved" key={c.id}>
          <div>
            <b>{c.name}</b>
            <div className="muted small">{money(c.totalCents, true)}, price held until {new Date(c.heldUntil).toLocaleDateString()}. <a href={`#/c/${c.resumeToken}`}>Link</a></div>
          </div>
          <div className="actions">
            <button onClick={() => finance(c.id)}>Monthly payments</button>
            <button className="primary" onClick={() => checkout(c.id)}>Sign and pay deposit</button>
          </div>
        </div>
      ))}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

function Preview({ leadId, sel }: { leadId: string; sel: Selections }) {
  const [homes, setHomes] = useState<any[]>([]);
  const [home, setHome] = useState<string>("ranch_hip");
  const [photo, setPhoto] = useState<string | null>(null);
  const [points, setPoints] = useState<{ x: number; y: number }[]>([]);
  const [img, setImg] = useState<{ image: string; width: number; height: number } | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    api("/api/sample-homes").then(setHomes);
  }, []);
  useEffect(() => {
    setMsg("");
    api("/api/visualize", { body: { leadId, productCode: sel.productCode, colorCode: sel.colorCode, points, ...(photo ? { photo } : { sampleHomeId: home }) } })
      .then(setImg)
      .catch((e) => {
        setImg(null);
        setMsg((e as Error).message);
      });
  }, [sel.productCode, sel.colorCode, home, photo, points, leadId]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    // Resize on the phone before upload: a 12 MP photo becomes about 200 KB.
    const im = new Image();
    im.onload = () => {
      const scale = Math.min(1, 1280 / im.width);
      const c = document.createElement("canvas");
      c.width = Math.round(im.width * scale);
      c.height = Math.round(im.height * scale);
      c.getContext("2d")!.drawImage(im, 0, 0, c.width, c.height);
      setPoints([]);
      setPhoto(c.toDataURL("image/jpeg", 0.88));
      URL.revokeObjectURL(im.src);
    };
    im.src = URL.createObjectURL(file);
  };
  const tap = (e: MouseEvent<HTMLImageElement>) => {
    if (!img) return;
    const r = e.currentTarget.getBoundingClientRect();
    setPoints([{ x: ((e.clientX - r.left) / r.width) * img.width, y: ((e.clientY - r.top) / r.height) * img.height }]);
  };

  return (
    <div className="card">
      <h3>See it on a home</h3>
      <div className="homes">
        {homes.map((h) => (
          <button key={h.id} className={!photo && h.id === home ? "on" : ""} onClick={() => { setPhoto(null); setPoints([]); setHome(h.id); }}>{h.name}</button>
        ))}
        <label className="upload">Upload a photo<input type="file" accept="image/*" capture="environment" onChange={(e) => upload(e.target.files?.[0])} /></label>
      </div>
      {img && <img className="preview" src={img.image} alt="Roof preview" onClick={tap} />}
      {msg && <p className="warn">{msg}</p>}
      <p className="muted small">
        {points.length ? <>Showing the section you tapped. <button className="link" onClick={() => setPoints([])}>Show every section</button></> : "Tap one roof section to preview it on its own."}
      </p>
    </div>
  );
}

export function ContractPage({ id }: { id: string }) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const x = await api(`/api/contracts/${id}`);
        if (stop) return;
        setC(x);
        if (["sent", "deposited", "change_order"].includes(x.status) || (x.status === "signed" && x.payment?.status === "succeeded")) setTimeout(load, 2000);
      } catch (e) {
        setErr((e as Error).message);
      }
    };
    load();
    return () => {
      stop = true;
    };
  }, [id]);
  const pay = async () => {
    try {
      location.href = (await api(`/api/contracts/${id}/deposit`, { body: {} })).checkoutUrl;
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (!c) return <div className="card narrow">{err || "Loading..."}</div>;
  const text: Record<string, string> = {
    sent: "Waiting for your signature.",
    signed: "Signed. The last step is your deposit.",
    deposited: "Deposit received. We've ordered the full measurement report for your roof and will confirm the final price.",
    change_order: "The full measurement report changed your price by more than 5%. We've sent you a change order to review and sign.",
    verified: "All set. Your measurement is confirmed and your job is scheduled with our production team.",
    declined: "This agreement was declined. Reach out any time if you'd like to revisit it.",
  };
  return (
    <>
      <Steps at={3} />
      <div className="card narrow">
        <h2>Your roof replacement agreement</h2>
        <p>{text[c.status]}</p>
        <table className="groups">
          <tbody>
            <tr><td>Contract price</td><td>{money(c.totalCents)}</td></tr>
            <tr><td>Deposit</td><td>{money(c.depositCents)}{c.payment?.status === "succeeded" ? " (paid)" : ""}</td></tr>
            {c.changeOrder && <tr><td>Change order</td><td>{money(c.changeOrder.previous_total_cents)} to {money(c.changeOrder.new_total_cents)} ({c.changeOrder.status})</td></tr>}
          </tbody>
        </table>
        {c.status === "signed" && c.payment?.status !== "succeeded" && <button className="primary" onClick={pay}>Pay the {money(c.depositCents, true)} deposit</button>}
        {c.payment?.status === "amount_mismatch" && <p className="warn">That payment didn't match your deposit, so we're holding it for review. We'll be in touch.</p>}
        <p><a href={`/api/contracts/${id}/pdf`} target="_blank" rel="noreferrer">Download the agreement (PDF)</a></p>
        {err && <p className="error">{err}</p>}
        <a href="#/">Back to my roof</a>
      </div>
    </>
  );
}

export function FinancingPage({ id }: { id: string }) {
  const [f, setF] = useState<any>(undefined);
  useEffect(() => {
    api(`/api/configurations/${id}/financing`).then(setF);
  }, [id]);
  return (
    <div className="card narrow">
      <h2>Monthly payments</h2>
      {f === undefined && <p>Loading...</p>}
      {f?.status === "approved" && (
        <p>You prequalified for about <b>{money(f.terms.monthlyPaymentCents, true)} a month</b> over {f.terms.termMonths} months at {(f.terms.aprBps / 100).toFixed(2)}% APR on {money(f.amount_cents, true)}.</p>
      )}
      {f?.status === "declined" && <p>The lender couldn't prequalify this amount. You can still pay by card or bank, or talk to us about other options.</p>}
      {(f === null || f?.status === "started") && <p>We haven't heard back from the lender yet.</p>}
      <a href="#/">Back to my roof</a>
    </div>
  );
}

export function useResume(token: string | null) {
  const [state, setState] = useState<{ selections: Selections | null; note: string; ready: boolean }>({ selections: null, note: "", ready: !token });
  useEffect(() => {
    if (!token) return;
    api(`/api/configurations/resume/${token}`)
      .then((r) => {
        localStorage.setItem(LEAD_KEY, r.leadId);
        const note = r.repriced
          ? `Your saved price hold ended, so "${r.name}" was repriced on today's prices: ${money(r.previousTotalCents, true)} then, ${money(r.quote.totalCents, true)} now.`
          : `Welcome back. "${r.name}" is held at ${money(r.quote.totalCents, true)} until ${new Date(r.heldUntil).toLocaleDateString()}.`;
        setState({ selections: r.selections, note, ready: true });
      })
      .catch((e) => setState({ selections: null, note: (e as Error).message, ready: true }));
  }, [token]);
  return state;
}
