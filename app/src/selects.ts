let outsideBound = false;

function closeAll(except?: HTMLElement) {
  document.querySelectorAll<HTMLElement>(".custom-select").forEach((wrapper) => {
    if (wrapper === except) return;
    const menu = wrapper.querySelector<HTMLElement>(".custom-select-menu");
    const button = wrapper.querySelector<HTMLElement>(".custom-select-button");
    if (menu) menu.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
    wrapper.classList.remove("open");
  });
}

export function enhanceSelects(root: ParentNode = document) {
  if (!outsideBound) {
    outsideBound = true;
    document.addEventListener("pointerdown", (event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".custom-select")) closeAll();
    });
    window.addEventListener("resize", () => closeAll());
  }

  root
    .querySelectorAll<HTMLSelectElement>("select:not([data-enhanced])")
    .forEach((select) => {
      select.dataset.enhanced = "true";
      select.classList.add("native-select");

      const wrapper = document.createElement("span");
      wrapper.className = "custom-select";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "custom-select-button";
      button.setAttribute("aria-haspopup", "listbox");
      button.setAttribute("aria-expanded", "false");
      button.disabled = select.disabled;
      const label = document.createElement("span");
      label.className = "custom-select-label";
      const caret = document.createElement("span");
      caret.className = "custom-select-caret";
      caret.textContent = "\u25be";
      button.append(label, caret);

      const menu = document.createElement("div");
      menu.className = "custom-select-menu";
      menu.setAttribute("role", "listbox");
      menu.hidden = true;

      const options = Array.from(select.options);
      options.forEach((option) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "custom-select-option";
        item.setAttribute("role", "option");
        item.dataset.value = option.value;
        item.textContent = option.textContent ?? "";
        item.addEventListener("click", (event) => {
          event.stopPropagation();
          choose(option.value);
        });
        menu.appendChild(item);
      });

      const sync = () => {
        button.disabled = select.disabled;
        const selected = select.options[select.selectedIndex];
        label.textContent = selected?.textContent ?? "";
        Array.from(menu.querySelectorAll<HTMLButtonElement>(".custom-select-option")).forEach(
          (item, index) => {
            const text = select.options[index]?.textContent ?? "";
            if (item.textContent !== text) item.textContent = text;
            const isSelected = item.dataset.value === select.value;
            item.classList.toggle("selected", isSelected);
            item.setAttribute("aria-selected", String(isSelected));
          },
        );
      };

      const close = () => {
        menu.hidden = true;
        button.setAttribute("aria-expanded", "false");
        wrapper.classList.remove("open");
      };

      const choose = (value: string) => {
        close();
        if (select.value === value) {
          button.focus();
          return;
        }
        select.value = value;
        sync();
        select.dispatchEvent(new Event("change", { bubbles: true }));
        button.focus();
      };

      const open = () => {
        closeAll(wrapper);
        const rect = button.getBoundingClientRect();
        menu.style.left = `${rect.left}px`;
        menu.style.top = `${rect.bottom + 4}px`;
        menu.style.minWidth = `${Math.max(rect.width, 140)}px`;
        menu.hidden = false;
        button.setAttribute("aria-expanded", "true");
        wrapper.classList.add("open");
        const selectedItem = menu.querySelector<HTMLButtonElement>(
          ".custom-select-option.selected",
        );
        (
          selectedItem ?? menu.querySelector<HTMLButtonElement>(".custom-select-option")
        )?.focus();
      };

      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (menu.hidden) open();
        else close();
      });
      button.addEventListener("keydown", (event) => {
        if (
          event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "Enter" ||
          event.key === " "
        ) {
          event.preventDefault();
          open();
        } else if (event.key === "Escape") {
          close();
        }
      });
      menu.addEventListener("keydown", (event) => {
        const items = Array.from(
          menu.querySelectorAll<HTMLButtonElement>(".custom-select-option"),
        );
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          button.focus();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          items[(index + 1) % items.length]?.focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          items[(index - 1 + items.length) % items.length]?.focus();
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          (document.activeElement as HTMLButtonElement)?.click();
        } else if (event.key === "Tab") {
          close();
        }
      });

      select.addEventListener("change", sync);
      select.after(wrapper);
      wrapper.append(button, menu);
      select.tabIndex = -1;
      select.setAttribute("aria-hidden", "true");
      (wrapper as HTMLElement & { syncValue?: () => void }).syncValue = sync;
      sync();
    });
}

export function refreshSelects(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>(".custom-select").forEach((wrapper) => {
    const sync = (wrapper as HTMLElement & { syncValue?: () => void }).syncValue;
    sync?.();
  });
}

export function resetSelect(select: HTMLSelectElement) {
  const wrapper = select.nextElementSibling;
  if (wrapper instanceof HTMLElement && wrapper.classList.contains("custom-select")) {
    wrapper.remove();
  }
  delete select.dataset.enhanced;
  select.classList.remove("native-select");
  select.removeAttribute("aria-hidden");
  select.tabIndex = 0;
  enhanceSelects(select.parentElement ?? document);
}
