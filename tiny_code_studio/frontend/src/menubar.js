// VS Code-style menu bar. On narrow screens it folds into one ☰ menu with section
// headers, which is far friendlier to thumbs than nested submenus.
import { closeMenu, contextMenu, el } from './ui.js';

const narrow = () => matchMedia('(max-width: 720px)').matches;

/** menus: [{ label, items: [...contextMenu items] }] */
export function menuBar(host, menus) {
  let open = -1; // index of the open top-level menu; menus.length = the ☰ menu
  const tops = menus.map((m, i) => el('button', {
    class: 'mb-top', role: 'menuitem', 'aria-haspopup': 'true', text: m.label,
    onclick: () => (open === i ? closeMenu() : show(i)),
    onpointerenter: () => open >= 0 && open < menus.length && open !== i && show(i),
  }));
  const burger = el('button', {
    class: 'mb-burger icon-btn codicon codicon-menu', title: 'Menu', 'aria-haspopup': 'true',
    onclick: () => (open === menus.length ? closeMenu() : show(menus.length)),
  });
  host.replaceChildren(burger, ...tops);
  // Clicking the bar must not steal focus from the editor (keeps selection for Cut/Copy etc.).
  host.addEventListener('mousedown', (e) => e.preventDefault());

  function show(i, viaKeyboard = false) {
    const all = i === menus.length;
    const anchor = all ? burger : tops[i];
    const items = all
      ? menus.flatMap((m) => [{ header: m.label }, ...m.items])
      : menus[i].items;
    const r = anchor.getBoundingClientRect();
    const m = contextMenu(r.left, r.bottom + 2, items, {
      className: `mb-drop${all ? ' mb-all' : ''}`,
      ignore: host,
      onClose: () => {
        anchor.classList.remove('open');
        if (open === i) open = -1;
      },
      onArrow: all ? null : (d) => show((i + d + menus.length) % menus.length, true),
    });
    open = i;
    anchor.classList.add('open');
    if (viaKeyboard) m.step(1);
  }

  return {
    /** F10 / Alt-tap style entry for keyboard users. */
    focusFirst: () => show(narrow() ? menus.length : 0, true),
  };
}
