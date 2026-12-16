/** Generic on/off switch (styled by `.theme-switch`, a name kept from the removed dark-mode
 *  toggle) for boolean settings (currently: 通知設定 tab's 5 toggles). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="theme-switch"
      data-on={checked}
      onClick={() => onChange(!checked)}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
    />
  );
}
