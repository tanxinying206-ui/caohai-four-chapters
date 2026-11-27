/**
 * Read the pinned p118 map from the same-origin host. This adapter does not
 * mutate the frame or decide whether the player should transfer.
 */
export function read(frameWindow) {
  const pending = { ready: false, complete: null, safeToOfferTransition: false };
  if (!frameWindow) return pending;

  try {
    const game = frameWindow.__yjj;
    const quest = game?.QUEST;
    const boot = frameWindow.document.getElementById('boot');
    const ready = Boolean(game?.bee?.group && boot?.classList.contains('gone'));
    if (!ready || !Number.isInteger(quest?.repaired)) return pending;

    const complete = quest.repaired >= 2;
    const blessing = frameWindow.document.getElementById('restorationBlessing');
    const safeToOfferTransition = complete
      && !quest.playing
      && typeof frameWindow.__glideState === 'function'
      && !frameWindow.__glideState()
      && blessing?.hidden === true;
    return { ready: true, complete, safeToOfferTransition };
  } catch (error) {
    if (error?.name === 'SecurityError') return pending;
    throw error;
  }
}
