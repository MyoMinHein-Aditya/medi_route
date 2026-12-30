import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  MapPin,
  Minus,
  Navigation,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  TriangleAlert,
  Undo2,
  Wifi,
  WifiOff,
  X,
  createIcons
} from 'lucide';

// Keys are the PascalCase forms of the data-lucide names used on the page.
const icons = {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  MapPin,
  Minus,
  Navigation,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  TriangleAlert,
  Undo2,
  Wifi,
  WifiOff,
  X
};

export const drawIcons = () => createIcons({ icons });

/** Swaps the icon inside a host element. */
export function setIcon(host, name) {
  if (host.dataset.icon === name) return;
  host.dataset.icon = name;
  const icon = document.createElement('i');
  icon.dataset.lucide = name;
  icon.setAttribute('aria-hidden', 'true');
  host.replaceChildren(icon);
  drawIcons();
}
