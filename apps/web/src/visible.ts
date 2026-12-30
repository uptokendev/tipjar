/** setInterval that does nothing while the tab is hidden. Returns the function that stops it. */
export function intervalWhileVisible(tick: () => void, ms: number, hidden: () => boolean = () => document.hidden): () => void {
  const timer = setInterval(() => {
    if (!hidden()) tick();
  }, ms);
  return () => clearInterval(timer);
}
