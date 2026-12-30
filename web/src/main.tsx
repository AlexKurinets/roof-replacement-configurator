import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./Admin";
import { ContractPage, FinancingPage, Homeowner, useResume } from "./Homeowner";
import "./styles.css";

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function Resume({ token }: { token: string }) {
  const r = useResume(token);
  if (!r.ready) return <div className="card narrow">Opening your saved roof...</div>;
  return (
    <>
      {r.note && <div className="banner">{r.note}</div>}
      <Homeowner resumeSelections={r.selections} />
    </>
  );
}

function App() {
  const hash = useHash();
  const [, route, id] = hash.split("/");
  let page;
  if (route === "admin") page = <Admin />;
  else if (route === "contract" && id) page = <ContractPage id={id} />;
  else if (route === "financing" && id) page = <FinancingPage id={id} />;
  else if (route === "c" && id) page = <Resume token={id} />;
  else page = <Homeowner />;
  return (
    <>
      <header className="top">
        <a href="#/" className="brand">Calloway Springs Roofing <small>(synthetic)</small></a>
        <a href="#/admin" className="muted small">Admin</a>
      </header>
      <main>{page}</main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
