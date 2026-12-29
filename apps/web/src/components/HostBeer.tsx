/** After a paid beer: a beer for the people who run this site, as a separate payment on their own jar. */
import { HOST_JAR } from "../config";

export function HostBeer({ current }: { current: string }) {
  if (!HOST_JAR || HOST_JAR.slug === current) return null;
  return (
    <div className="host-beer">
      <p>{HOST_JAR.name} runs this site for free. No fees, no cut of your beer.</p>
      <a className="button secondary" href={`/${HOST_JAR.slug}`} target="_blank" rel="noreferrer">
        Buy {HOST_JAR.name} a beer too
      </a>
    </div>
  );
}
