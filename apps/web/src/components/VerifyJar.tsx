/**
 * Verify a jar: put a small file on the project's website or in its GitHub repo, then
 * press Check. No signature: the file itself is the proof.
 */
import { jarFileFor } from "@tipjar/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { checkVerification, getVerification, type PublicJar, type VerificationPlace } from "../api";
import { CopyRow } from "./ShareJar";

function Place({ place }: { place: VerificationPlace }) {
  return (
    <div className="verify-place">
      <div className="row">
        <strong>{place.kind === "domain" ? "Website" : "GitHub"}: {place.label}</strong>
        {place.verified ? <span className="ok">Verified</span> : <span className="muted small">{place.checkedAt ? "Not verified" : "Not checked yet"}</span>}
      </div>
      <div className="small muted">
        {place.kind === "domain" ? (
          <>
            Put the file at{" "}
            <a href={place.fileUrl} target="_blank" rel="noreferrer noopener" className="mono">
              {place.fileUrl}
            </a>
          </>
        ) : (
          <>
            Add it as <span className="mono">tipjar.json</span> in the root of{" "}
            <a href={place.viewUrl} target="_blank" rel="noreferrer noopener">
              {place.viewUrl.replace("https://", "")}
            </a>{" "}
            (default branch)
          </>
        )}
      </div>
      {place.reason && <div className={`small ${place.verified ? "muted" : "hint error"}`}>{place.reason}</div>}
    </div>
  );
}

export function VerifyJar({ jar }: { jar: PublicJar }) {
  const qc = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const status = useQuery({ queryKey: ["verification", jar.slug], queryFn: () => getVerification(jar.slug) });
  const check = useMutation({
    mutationFn: () => checkVerification(jar.slug),
    onMutate: () => setNote(null),
    onSuccess: (r) => {
      qc.setQueryData(["verification", jar.slug], { places: r.places });
      void qc.invalidateQueries({ queryKey: ["jar", jar.slug] });
      if (r.recent) setNote("This jar was checked less than 30 seconds ago. Wait a moment and press Check again.");
    },
    onError: (e) => setNote((e as Error).message),
  });
  const places = status.data?.places ?? [];

  return (
    <div className="card">
      <h2>Verify your jar</h2>
      <p className="muted small">
        Show tippers that this jar belongs to your website or GitHub. Publish this file in one of the places below, then press
        Check. The jar page then shows "Verified" with your site or repo name.
      </p>
      <CopyRow multiline rows={jar.wallets.evm && jar.wallets.solana ? 12 : 10} value={jarFileFor(jar)} />
      {status.isLoading && <div className="hint">Loading…</div>}
      {!status.isLoading && places.length === 0 && (
        <div className="hint">Add your website or GitHub link to the jar and save it. Then come back here.</div>
      )}
      {places.map((p) => (
        <Place key={p.kind} place={p} />
      ))}
      {places.length > 0 && (
        <button className="button secondary" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? "Checking…" : "Check"}
        </button>
      )}
      {note && <div className="hint">{note}</div>}
      <div className="hint">
        We read the file again every day. If you change a wallet of this jar, change the file too: the badge comes back when they
        match.
      </div>
    </div>
  );
}
