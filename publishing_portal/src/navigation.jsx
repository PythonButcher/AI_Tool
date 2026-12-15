import { useSyncExternalStore } from 'react';

function subscribe(callback) {
  window.addEventListener('popstate', callback);
  return () => window.removeEventListener('popstate', callback);
}

export function useLocation() {
  return new URL(useSyncExternalStore(subscribe, () => window.location.href));
}

export function navigate(href, { replace = false } = {}) {
  const target = new URL(href, window.location.href);
  if (target.href === window.location.href) return;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', target);
  window.dispatchEvent(new Event('popstate'));
}

export function Link({ href, onClick, ...props }) {
  function follow(event) {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.altKey || event.shiftKey || (props.target && props.target !== '_self')) return;
    event.preventDefault();
    navigate(href);
  }
  return <a href={href} onClick={follow} {...props} />;
}
