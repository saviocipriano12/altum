/** Keep the floating help button above the visible inbox composer. */
export function observeSupportLauncherPosition(launcher: HTMLElement) {
  let frame = 0;
  let observedComposer: HTMLElement | null = null;

  const update = () => {
    frame = 0;
    const composer = document.querySelector<HTMLElement>(".inbox-workspace .inbox-chat-composer");
    if (composer !== observedComposer) {
      if (observedComposer) resizeObserver.unobserve(observedComposer);
      observedComposer = composer;
      if (composer) resizeObserver.observe(composer);
    }
    if (!composer || !composer.getClientRects().length) {
      launcher.style.removeProperty("--support-composer-offset");
      return;
    }
    const bounds = composer.getBoundingClientRect();
    const button = launcher.getBoundingClientRect();
    if (bounds.height <= 0 || bounds.top >= window.innerHeight || bounds.bottom <= 0 ||
        button.right <= bounds.left || button.left >= bounds.right) {
      launcher.style.removeProperty("--support-composer-offset");
      return;
    }
    launcher.style.setProperty("--support-composer-offset",
      Math.max(0, window.innerHeight - bounds.top + 12) + "px");
  };
  const scheduleUpdate = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  const resizeObserver = new ResizeObserver(scheduleUpdate);
  const mutationObserver = new MutationObserver(scheduleUpdate);
  mutationObserver.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", scheduleUpdate);
  window.addEventListener("scroll", scheduleUpdate, true);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", scheduleUpdate);
  viewport?.addEventListener("scroll", scheduleUpdate);
  scheduleUpdate();

  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    window.removeEventListener("resize", scheduleUpdate);
    window.removeEventListener("scroll", scheduleUpdate, true);
    viewport?.removeEventListener("resize", scheduleUpdate);
    viewport?.removeEventListener("scroll", scheduleUpdate);
    launcher.style.removeProperty("--support-composer-offset");
  };
}
