'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { startVerification, refreshVerification } from '../actions';

declare global {
  interface Window {
    verifyInvestor?: (token: string, options: Record<string, string | undefined>) => void;
  }
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.verifyInvestor) return resolve();
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    const s = existing ?? document.createElement('script');
    s.addEventListener('load', () => resolve(), { once: true });
    s.addEventListener('error', () => reject(new Error("Couldn't load VerifyInvestor. Check your connection and try again.")), { once: true });
    if (!existing) {
      s.src = src;
      s.async = true;
      document.body.appendChild(s);
    }
  });
}

/** Opens VerifyInvestor's verification window; when the investor closes it, checks the result. */
export function VerifyButton({ subId, label }: { subId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function check() {
    setMsg('Checking your verification status…');
    const r = await refreshVerification(subId);
    if (r.error) setMsg(r.error);
    else if (r.status === 'accredited') setMsg('Verified. Your certificate is on file.');
    else if (r.status === 'not_accredited') setMsg("VerifyInvestor couldn't confirm accredited status. Contact the fund manager if you think that's wrong.");
    else if (r.status === 'none') setMsg('Start with the verify button first.');
    else setMsg('Thanks. VerifyInvestor is reviewing your information (usually within a business day). This page will show the result.');
    router.refresh();
  }

  async function open() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await startVerification(subId);
      if (!r.ok) throw new Error(r.error);
      await loadScript(r.scriptUrl);
      if (!window.verifyInvestor) throw new Error("VerifyInvestor didn't load. Try again.");
      document.addEventListener('modalClosed', () => void check(), { once: true });
      window.verifyInvestor(r.embedToken, {
        identifier: r.identifier,
        portal_name: r.portalName,
        deal_name: r.dealName,
        legal_name: r.legalName,
        email: r.email ?? undefined,
      });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" onClick={open} disabled={busy}>{busy ? 'Opening…' : label}</button>
        <button type="button" className="ghost" onClick={() => void check()}>Check status</button>
      </div>
      {msg && <p className="small" role="status" style={{ margin: 0 }}>{msg}</p>}
    </div>
  );
}
