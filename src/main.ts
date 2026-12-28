import './ui/styles.css';
import { PlayablesAdapter } from './sdk/playables';
import { ClueChainApp } from './ui/app';

const playables = new PlayablesAdapter();

// Signal first visual frame ASAP (inline deep-navy boot shell is already painted)
requestAnimationFrame(() => {
  playables.notifyFirstFrameReady();
});

const root = document.getElementById('app');
if (root) {
  const app = new ClueChainApp(root, playables);
  void app.init();
}
