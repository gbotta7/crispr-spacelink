"use client";

import { useEffect, useMemo, useRef, useState } from "react";

/**
 * A text input that filters a list of options as you type, with a
 * dropdown of matches to pick from (click or arrow keys + Enter).
 * Unlike a plain <select>, this lets the user narrow a long list by
 * typing instead of scrolling through every option.
 *
 * `options`: [{ value, label, hint? }]
 *   - `label` is what's shown/typed/matched against.
 *   - `value` is what's reported back via onChange (defaults to label).
 *   - `hint` is optional secondary text shown at the right of each row
 *     (e.g. a count), never part of what's typed or matched.
 *
 * `value`: the currently committed option's `value` (or "" for none).
 * `onChange(value)`: called when the user picks an option.
 *
 * `clearOnSelect` switches the box into "add" mode, for building a list:
 * picking an option (click, or Enter) reports it via onChange and empties
 * the box so the next one can be typed straight away, rather than leaving
 * the pick displayed. The same option can be picked again, and `value`
 * should be left as "". Enter then only picks something the user actually
 * typed or arrowed to, so pressing it in an empty box never adds the
 * first option by accident, and a typed name that matches an option
 * exactly wins over a longer name that merely contains it.
 */
export default function Combobox({
  id,
  label,
  placeholder = "Type to search…",
  disabledPlaceholder = "",
  options,
  value,
  onChange,
  disabled = false,
  clearOnSelect = false,
}) {
  const committedLabel = useMemo(() => {
    const match = options.find((o) => o.value === value);
    return match ? match.label : "";
  }, [options, value]);

  const [inputValue, setInputValue] = useState(committedLabel);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef(null);
  // True once the user has moved the highlight with the arrow keys
  // (only consulted in clearOnSelect mode, see the Enter handler).
  const arrowed = useRef(false);

  // Keep the input's text synced with the committed value whenever it
  // changes from outside (e.g. species changing resets filename).
  useEffect(() => {
    setInputValue(committedLabel);
  }, [committedLabel]);

  const filtered = useMemo(() => {
    const q = inputValue.trim().toLowerCase();
    if (!q || q === committedLabel.toLowerCase()) return options;
    return options.filter((opt) => opt.label.toLowerCase().includes(q));
  }, [options, inputValue, committedLabel]);

  useEffect(() => {
    setHighlight(0);
  }, [filtered.length, open]);

  const commit = (opt) => {
    setInputValue(clearOnSelect ? "" : opt.label);
    setOpen(false);
    arrowed.current = false;
    if (clearOnSelect || opt.value !== value) onChange(opt.value);
  };

  const revert = () => {
    setInputValue(committedLabel);
    setOpen(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      arrowed.current = true;
      setHighlight((h) => Math.min(h + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      arrowed.current = true;
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (clearOnSelect) {
        const typed = inputValue.trim().toLowerCase();
        if (!typed && !arrowed.current) return;
        const exact = arrowed.current ? null : filtered.find((o) => o.label.toLowerCase() === typed);
        const target = exact || filtered[highlight];
        if (target) commit(target);
        return;
      }
      if (filtered[highlight]) commit(filtered[highlight]);
    } else if (e.key === "Escape") {
      revert();
    }
  };

  return (
    <div className="genome-selector-field combobox">
      <label className="genome-selector-label" htmlFor={id}>
        {label}
      </label>
      <div className="combobox-shell">
        <input
          id={id}
          className="select-input combobox-input"
          type="text"
          autoComplete="off"
          disabled={disabled}
          placeholder={disabled ? disabledPlaceholder : placeholder}
          value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            arrowed.current = false;
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          // After a pick the input keeps focus, so onFocus won't fire again:
          // clicking it must reopen the list by itself.
          onClick={() => setOpen(true)}
          onBlur={revert}
          onKeyDown={handleKeyDown}
        />
        {open && !disabled && (
          <ul className="combobox-list" ref={listRef}>
            {filtered.length === 0 && <li className="combobox-empty">No matches</li>}
            {filtered.map((opt, i) => (
              <li
                key={opt.value}
                className={`combobox-option${i === highlight ? " is-highlighted" : ""}`}
                // preventDefault keeps the input focused so onBlur doesn't
                // fire (and revert()) before this click is handled.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => commit(opt)}
                onMouseEnter={() => setHighlight(i)}
              >
                <span>{opt.label}</span>
                {opt.hint && <span className="combobox-hint">{opt.hint}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
