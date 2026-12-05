"""Create a folder, then drag a recent chat into it using its real drop zone."""

from playwright.sync_api import expect


SETTINGS = {
    "gptFolderEnabled": True,
    "gptFolderFloatingModeEnabled": False,
    "gptFolderHideArchivedNudgeShown": True,
    "gptFolderHideArchivedConversations": True,
    "gptTimelineEnabled": False,
}

FOLDER_NAME = "城市漫步"


def prepare(html):
    # Allow the text field to shrink inside the narrow sidebar flex row.
    return html.replace("</style>", "input { min-width: 0; text-overflow: ellipsis; }</style>", 1)


def _center(locator):
    rect = locator.bounding_box()
    assert rect, f"Missing bounds for {locator}"
    return rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2


def run(page, shot):
    container = page.locator(".gv-folder-container:visible")
    add = container.locator(".gv-folder-add-btn")
    expect(add).to_be_visible()
    x, y = _center(add)
    sidebar = (171, y + 72, 3.95)
    shot(focus=(390, y + 32, 1.65), cursor=(350, y + 70), hold=.6, move=0)

    add.hover()
    shot(focus=sidebar, cursor=(x, y), move=.8, hold=.18)
    add.click()
    name = container.locator(".gv-folder-name-input")
    expect(name).to_be_focused()
    shot(focus=sidebar, cursor=(x, y), move=0, hold=.4, click=True)
    for i in range(1, len(FOLDER_NAME) + 1):
        name.fill(FOLDER_NAME[:i])
        shot(focus=sidebar, cursor=(x, y), move=0, hold=.1 if i < len(FOLDER_NAME) else .35)
    save = container.locator(".gv-folder-inline-save")
    point = _center(save)
    save.click()
    folder = container.locator(".gv-folder-item").filter(has_text=FOLDER_NAME)
    expect(folder).to_be_visible()
    shot(focus=sidebar, cursor=point, move=.28, hold=.5, click=True)

    source = page.locator('#history a[href*="/c/"]').first
    title = source.inner_text().strip()
    cid = source.get_attribute("href").split("/c/")[1]
    start = _center(source)
    dest = _center(folder)
    drag_view = (171, y + 72, 3.95)
    source.hover()
    shot(focus=drag_view, cursor=start, hold=.34, move=.48)
    page.mouse.down()
    page.mouse.move(start[0] - 12, start[1], steps=4)
    shot(focus=drag_view, cursor=(start[0]-12, start[1]), hold=.16, move=.1)
    page.mouse.move(*dest, steps=6)
    page.mouse.move(*dest)
    expect(container.locator(".gv-folder-dragover")).to_be_visible()
    shot(focus=drag_view, cursor=dest, hold=.32, move=.44)
    page.mouse.up()

    filed = folder.locator(".gv-folder-conversation")
    expect(filed).to_be_visible()
    expect(filed).to_have_attribute("data-conversation-id", cid)
    expect(filed).to_contain_text(title)
    page.wait_for_timeout(220)
    shot(focus=drag_view, cursor=dest, hold=.28, move=0)
    page.mouse.move(294, _center(filed)[1])
    page.wait_for_timeout(220)
    shot(focus=(171, y + 67, 4.05), cursor=(294, _center(filed)[1]), hold=1.2, move=.52)
