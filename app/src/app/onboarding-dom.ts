import { t } from "../i18n";
import type { CatalogPlugin } from "./types";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

export function buttonWithArrow(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = button(label, className, onClick);
  const arrow = el("span", "ob-arrow", "\u2192");
  arrow.setAttribute("aria-hidden", "true");
  node.appendChild(arrow);
  return node;
}

export function pluginIcon(plugin: CatalogPlugin): HTMLElement {
  const icon = el("span", "ob-lang-icon");
  if (plugin.icon && /^data:image\/(svg\+xml|png);base64,/.test(plugin.icon)) {
    const img = el("img");
    img.src = plugin.icon;
    img.alt = "";
    icon.appendChild(img);
  } else {
    icon.textContent = (Array.from(plugin.name.trim())[0] ?? "?").toUpperCase();
    icon.classList.add("ob-lang-fallback");
  }
  return icon;
}


export function selectField(
  id: string,
  labelKey: string,
  options: [string, string][],
  value: string,
  onChange: (value: string) => void,
): HTMLElement {
  const field = el("label", "ob-field");
  field.appendChild(el("span", "ob-field-label", t(labelKey)));
  const select = el("select", "ob-select");
  select.id = id;
  for (const [optionValue, optionLabel] of options) {
    const option = el("option", "", optionLabel);
    option.value = optionValue;
    select.appendChild(option);
  }
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  field.appendChild(select);
  return field;
}

