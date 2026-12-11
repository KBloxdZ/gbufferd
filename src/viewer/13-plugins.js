const pluginCard = $('#cx-plugins', root),
  dhToggle = $('[data-dh-toggle]', root),
  dhNote = $('[data-dh-note]', root);
panes.plugins = pluginCard;
actions.plugins = () => showPane('plugins', pluginCard.hidden);
let dhBusy = false;
const syncDistantHorizons = () => {
  const control = engine()?.distantHorizons;
  if (!control) return;
  dhToggle.checked = control.enabled && control.supported;
  dhToggle.disabled = dhBusy || !control.supported || !!gbufferd.busy;
  const progress = control.progress;
  dhNote.textContent = dhBusy
    ? 'Recompiling the shaderpack'
    : !control.supported
      ? 'This shaderpack has no Distant Horizons support'
      : control.enabled && progress.total && progress.ready < progress.total
        ? 'Generating terrain, ' + progress.ready + ' of ' + progress.total + ' tiles'
        : 'Level of detail terrain out to ' + control.chunks + ' chunks';
};
dhToggle.addEventListener('change', async () => {
  const control = engine()?.distantHorizons;
  if (!control || dhBusy) return;
  const wanted = dhToggle.checked;
  dhBusy = true;
  syncDistantHorizons();
  try {
    await control.set(wanted);
    toast('Distant Horizons ' + (control.enabled ? 'on' : 'off'));
  } catch (error) {
    toast('Distant Horizons failed: ' + error.message);
  } finally {
    dhBusy = false;
    syncDistantHorizons();
  }
});
document.addEventListener('gbufferd-distantHorizons', syncDistantHorizons);
document.addEventListener('gbufferd-pack', syncDistantHorizons);
setInterval(() => {
  if (!pluginCard.hidden) syncDistantHorizons();
}, 500);
syncDistantHorizons();
