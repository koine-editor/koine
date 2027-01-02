export async function testThemeRow(client) {
  const styleRow = await client.evaluate(`(() => {
    const button = document.querySelector("#ui-style-manage");
    button?.click();
    const heights = ["#setting-ui-style + .custom-select .custom-select-button", "#ui-style-import", "#ui-style-folder"].map((sel) => document.querySelector(sel)?.getBoundingClientRect().height);
    const control = getComputedStyle(document.documentElement).getPropertyValue("--control-height").trim();
    const menu = document.querySelector("#ui-style-menu");
    const buttonRect = button.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const itemRect = document.querySelector("#ui-style-import").getBoundingClientRect();
    const hit = document.elementFromPoint(itemRect.left + itemRect.width / 2, itemRect.top + itemRect.height / 2);
    const menuVisible = menu.hidden === false
      && menuRect.top >= buttonRect.bottom
      && menuRect.bottom <= window.innerHeight
      && menu.contains(hit);
    button?.click();
    return { heights, control, menuVisible, menuHidden: menu.hidden };
  })()`);
  if (
    styleRow.control !== "28px" ||
    styleRow.heights.some((h) => h !== 28) ||
    !styleRow.menuVisible ||
    !styleRow.menuHidden
  ) {
    throw new Error(`theme row controls or manage menu are broken: ${JSON.stringify(styleRow)}`);
  }
}
