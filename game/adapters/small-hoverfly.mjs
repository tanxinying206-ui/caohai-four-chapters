/**
 * Read native state from the same-origin Mantis Isle frame.
 * Call with the iframe's contentWindow after navigating to the manifest entry.
 */
export function read(frameWindow) {
  const unavailable = { ready: false, complete: null, safeToOfferTransition: false };
  try {
    const doc = frameWindow?.document;
    const quest = frameWindow?.__QUEST;
    const game = frameWindow?.__xty;
    const boot = doc?.getElementById('boot');
    if (
      frameWindow?.__mainErr ||
      !boot?.classList.contains('gone') ||
      !game?.bee?.group ||
      typeof quest?.won !== 'boolean'
    ) return unavailable;

    const complete = quest.won;
    const endcard = doc.getElementById('endcard');
    const journal = doc.getElementById('journal');
    const guardsAsleep = game.MANTIS?.state === 'sleep' && game.MANTIS2?.state === 'sleep';
    return {
      ready: true,
      complete,
      safeToOfferTransition: complete && quest.touring === true &&
        endcard?.style.display === 'none' &&
        (!journal || journal.hidden) && guardsAsleep
    };
  } catch {
    return unavailable; // An inaccessible or not-yet-loaded frame is not ready.
  }
}
