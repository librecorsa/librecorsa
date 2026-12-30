/**
 * Calls `then` once `seconds` have gone by in which the page could have taken an answer, and gives back what cancels it.
 * A worker's answer waits in the page's queue while the page is busy (a phone preparing the garage: seconds on end), and
 * a plain timer runs out there with the answer beside it. Counted a second at a time, the page's queue is read between
 * two counts, and a busy spell is one count however long it was.
 */
export function afterQuietSeconds(seconds: number, then: () => void): () => void {
  let counted = 0;
  const timer = setInterval(() => {
    if (++counted < seconds) return;
    clearInterval(timer);
    then();
  }, 1000);
  return () => clearInterval(timer);
}
