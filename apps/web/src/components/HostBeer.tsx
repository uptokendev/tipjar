/** After a paid beer: a beer for the people who run this site, as a separate payment on their own jar. */
import { useQuery } from "@tanstack/react-query";
import { getJar } from "../api";
import { HOST_JAR } from "../config";

/** The host jar, only once the server confirms it is verified by the expected website or repo. */
export function useHostJar() {
  const q = useQuery({ queryKey: ["jar", HOST_JAR?.slug], queryFn: () => getJar(HOST_JAR!.slug), enabled: !!HOST_JAR, staleTime: 5 * 60_000, retry: 1 });
  if (!HOST_JAR || !q.data) return null;
  return q.data.verified?.some((v) => v.kind !== "x" && v.label.toLowerCase() === HOST_JAR!.verified) ? HOST_JAR : null;
}

export function HostBeer({ current }: { current: string }) {
  const host = useHostJar();
  if (!host || host.slug === current) return null;
  return (
    <div className="host-beer">
      <p>This site is free and open source. A beer for {host.name} helps keep it running.</p>
      <a className="button secondary" href={`/${host.slug}`} target="_blank" rel="noreferrer">
        Buy {host.name} a beer too
      </a>
    </div>
  );
}
