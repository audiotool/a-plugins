// Space plays or stops the track from anywhere on the page, as in Studio, except where Space already does something:
// typing, a select, an open dialog or menu, and a control the visitor reached with the keyboard (Space presses it).
const TYPES = /^(INPUT|TEXTAREA|SELECT)$/;
const PRESSES = "button, summary, a[href], label, [role=button], [role=switch], [role=checkbox], [role=radio], [role=tab], [role=option], [role=menuitem]";
const OPEN_UI = "dialog, [role=dialog], [role=menu], [role=listbox], details.nav-menu[open], details.bar-more[open]";
/** What's open on the page that Space should leave alone. */
export const OPEN_PAGE_UI = "dialog[open], details.nav-menu[open], details.bar-more[open]";

/**
 * Whether Space on `target` plays or stops the track. `keyboardFocus`: the target shows a keyboard focus ring
 * (:focus-visible), so Space presses it instead; a control focused by a click gives Space to the track. `open`: a dialog
 * or menu is open somewhere on the page.
 */
export function spacePlays(target, { keyboardFocus = false, open = false } = {}) {
  if (open) return false;
  if (!target?.closest) return true;
  if (target.isContentEditable || TYPES.test(target.tagName)) return false;
  if (target.closest(OPEN_UI)) return false;
  return !(keyboardFocus && target.closest(PRESSES));
}
