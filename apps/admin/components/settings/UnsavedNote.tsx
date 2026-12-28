/** Beside a form's save button: a settings page has several, and each saves only its own part. */
export function UnsavedNote({ unsaved }: { unsaved: boolean }) {
  return unsaved ? <span className="inventory-detail-hint" role="status">まだ保存していません。</span> : null;
}
