export const dockWidget = (host: HTMLElement) => {
  const dockHost = () => {
    const current = host.parentElement;
    const modal = document.activeElement?.closest("dialog:modal") ??
      (current?.matches("dialog:modal") ? current : document.querySelector("dialog:modal"));
    const parent = modal ?? document.body;
    if (parent === current) return;

    // Native modals make the rest of the page inert. Keep the widget in the dialog
    // and use the top layer so the dialog's transform or overflow can't clip it.
    parent.append(host);
    host.popover = modal ? "manual" : null;
    if (modal) host.showPopover();
  };
  host.addEventListener("click", (event) => {
    // Some dialogs treat any click outside their bounds as a backdrop click.
    if (host.popover) event.stopPropagation();
  });
  dockHost();
  document.addEventListener("focusin", dockHost);
  document.addEventListener("close", dockHost, true);
  const dock = () => {
    if (!host.isConnected || (host.popover && !host.parentElement?.matches("dialog:modal"))) dockHost();
  };
  const release = () => {
    document.removeEventListener("focusin", dockHost);
    document.removeEventListener("close", dockHost, true);
  };
  return { dock, release };
};
