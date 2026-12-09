import * as React from "react";
import { createPortal } from "react-dom";

const h = React.createElement;
const navigationKeys = new Set(["Escape", "ArrowDown", "ArrowUp", "Home", "End", "Enter", " "]);

function optionsOf(children) {
  return React.Children.toArray(children).flatMap((child) => {
    if (!React.isValidElement(child)) return [];
    if (child.type !== "option") return optionsOf(child.props.children);
    return [
      {
        value: String(child.props.value ?? child.props.children ?? ""),
        text: child.props.children,
        disabled: Boolean(child.props.disabled),
      },
    ];
  });
}

function glyph(path) {
  return h(
    "svg",
    {
      viewBox: "0 0 24 24",
      width: 14,
      height: 14,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
    },
    h("path", { d: path }),
  );
}

function place(trigger, menu, count) {
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(Math.max(180, rect.width), window.innerWidth - 16);
  const below = window.innerHeight - rect.bottom - 12;
  const above = rect.top - 12;
  const preferred = Math.min(288, count * 32 + 12);
  const up = below < preferred && above > below;
  const maxHeight = Math.min(preferred, Math.max(44, up ? above : below));
  Object.assign(menu.style, {
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    top: up ? "auto" : `${rect.bottom + 4}px`,
    bottom: up ? `${window.innerHeight - rect.top + 4}px` : "auto",
  });
}

function useMenu(open, count, trigger, menu, close) {
  React.useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return undefined;
    const anchor = trigger.current;
    const layer = menu.current;
    const topLayer = typeof layer.showPopover === "function";
    const position = () => place(anchor, layer, count);
    if (topLayer) {
      layer.setAttribute("popover", "manual");
      layer.showPopover();
    }
    position();
    const outside = (event) => {
      if (!anchor.contains(event.target) && !layer.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      if (topLayer) layer.hidePopover();
    };
  }, [open, count, trigger, menu, close]);
}

function nextOption(options, index, direction) {
  for (let offset = 1; offset <= options.length; offset++) {
    const candidate = (index + offset * direction + options.length * 2) % options.length;
    if (!options[candidate].disabled) return candidate;
  }
  return -1;
}

function navigate(event, handlers) {
  const key = event.key;
  if (key === "Tab") return handlers.close();
  if (!navigationKeys.has(key)) return;
  if (key === "Escape" && !handlers.open) return;
  event.preventDefault();
  event.stopPropagation();
  if (key === "Escape") handlers.close();
  else if (key === "Enter" || key === " ") {
    if (handlers.open) handlers.commit(handlers.active);
    else handlers.toggle();
  } else if (!handlers.open) handlers.toggle();
  else handlers.move(key);
}

export function PaseoSelect({ children, className, value, defaultValue, onChange, ...rest }) {
  const options = optionsOf(children);
  const [uncontrolled, setUncontrolled] = React.useState(defaultValue);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const trigger = React.useRef(null);
  const menu = React.useRef(null);
  const listId = React.useId();
  const selected = options.findIndex(
    (choice) => choice.value === String(value ?? uncontrolled ?? ""),
  );
  const close = React.useCallback(() => setOpen(false), []);
  useMenu(open, options.length, trigger, menu, close);
  React.useEffect(() => {
    if (open && active >= 0) menu.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function toggle() {
    if (open) return close();
    if (rest.disabled || !options.length) return;
    setActive(selected >= 0 && !options[selected].disabled ? selected : nextOption(options, -1, 1));
    setOpen(true);
  }
  function commit(index) {
    const choice = options[index];
    if (!choice || choice.disabled) return;
    if (value === undefined) setUncontrolled(choice.value);
    if (index !== selected) {
      const target = { value: choice.value, name: rest.name };
      onChange?.({ target, currentTarget: target });
    }
    close();
    trigger.current?.focus();
  }
  function move(key) {
    const backward = key === "ArrowUp" || key === "End";
    let index = active;
    if (key === "Home") index = -1;
    if (key === "End") index = 0;
    setActive(nextOption(options, index, backward ? -1 : 1));
  }

  const itemId = (index) => `${listId}-${index}`;
  return h(
    React.Fragment,
    null,
    h(
      "button",
      {
        ...rest,
        ref: trigger,
        type: "button",
        role: "combobox",
        className: ["wf-choice", className].filter(Boolean).join(" "),
        "aria-expanded": open,
        "aria-haspopup": "listbox",
        "aria-controls": open ? listId : undefined,
        "aria-activedescendant": open && active >= 0 ? itemId(active) : undefined,
        onClick: toggle,
        onKeyDown: (event) => navigate(event, { open, active, toggle, close, commit, move }),
      },
      h("span", { className: "wf-choice__name" }, options[selected]?.text ?? options[0]?.text),
      glyph(open ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"),
    ),
    open
      ? createPortal(
          h(
            "div",
            {
              ref: menu,
              id: listId,
              role: "listbox",
              className: "wf-choice-menu",
              "aria-label": rest["aria-label"],
            },
            options.map((option, index) =>
              h(
                "div",
                {
                  key: itemId(index),
                  id: itemId(index),
                  role: "option",
                  "aria-selected": index === selected,
                  "aria-disabled": option.disabled || undefined,
                  className: index === active ? "is-highlighted" : undefined,
                  onPointerMove: () => {
                    if (!option.disabled) setActive(index);
                  },
                  onPointerDown: (event) => event.preventDefault(),
                  onClick: () => commit(index),
                },
                h("span", null, option.text),
                index === selected ? glyph("m5 12 4 4L19 6") : null,
              ),
            ),
          ),
          document.body,
        )
      : null,
  );
}
