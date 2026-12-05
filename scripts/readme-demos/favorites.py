"""Star a question in the timeline, then find it grouped by conversation."""

from playwright.sync_api import expect
from timeline import prepare


SETTINGS = {"gptTimelineEnabled": True}


def _center(locator):
    bounds = locator.bounding_box()
    assert bounds, f"Missing bounds for {locator}"
    return bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2


def run(page, shot):
    toggle = page.locator(".timeline-preview-toggle")
    expect(toggle).to_be_visible()
    point = _center(toggle)
    shot(focus=(976, 397, 1.48), cursor=(1250, 400), hold=.52, move=0)
    # The list button fades in when the pointer approaches the timeline.
    rail = (point[0]+28, point[1])
    page.mouse.move(*rail)
    expect(toggle).to_have_css("opacity", "1")
    shot(focus=(1240, point[1], 2.8), cursor=rail, move=.65, hold=.22)
    toggle.click()
    preview = page.locator(".timeline-preview-panel.visible")
    expect(preview).to_be_visible()
    turn = preview.locator(".timeline-preview-item").nth(1)
    question = page.locator(".timeline-dot").nth(1).get_attribute("aria-label")
    expect(turn).to_contain_text(question)
    star = turn.locator(".timeline-preview-star")
    expect(star).to_have_attribute("aria-pressed", "false")
    page.wait_for_timeout(230)
    x, y = _center(preview)
    shot(focus=(x, y, 2.8), cursor=point, hold=.5, move=.23, click=True)

    point = _center(star)
    star.click()
    expect(star).to_have_attribute("aria-pressed", "true")
    page.wait_for_timeout(230)
    detail = (x, point[1]-14, 3.8)
    shot(focus=detail, cursor=point, hold=.35, move=.49, click=True)
    cursor = (point[0]+158, point[1]+18)
    page.mouse.move(*cursor)
    shot(focus=detail, cursor=cursor, hold=.48, move=.32)

    trigger = page.locator(".gv-pm-trigger")
    point = _center(trigger)
    trigger.click()
    favorites = page.locator(".gv-pm-favorites-btn")
    expect(favorites).to_be_visible()
    page.wait_for_timeout(290)
    shot(focus=(1236, 718, 2.6), cursor=point, hold=.4, move=.78, click=True)
    point = _center(favorites)
    favorites.click()
    sidebar = page.locator(".gv-favorites-sidebar:not(.gv-hl-history)")
    current = sidebar.locator(".gv-favorites-sidebar__section--current")
    row = current.locator(".gv-favorites-sidebar__row")
    expect(row).to_have_count(1)
    expect(row).to_contain_text(question)
    page.wait_for_timeout(280)
    x, y = _center(sidebar)
    shot(focus=(x, y+16, 2.54), cursor=point, hold=.65, move=.4, click=True)

    grouped = sidebar.locator('[data-view="grouped"]')
    point = _center(grouped)
    grouped.click()
    expect(grouped).to_have_attribute("aria-selected", "true")
    expect(sidebar.locator(".gv-favorites-sidebar__group-title")).to_contain_text(
        page.locator("#demo-title").inner_text()
    )
    x, y = _center(sidebar)
    shot(focus=(x, y, 2.78), cursor=point, hold=.46, move=.4, click=True)
    group = sidebar.locator(".gv-favorites-sidebar__group-title")
    cursor = (x+15, _center(group)[1]-38)
    page.mouse.move(*cursor)
    shot(focus=(x, y, 2.97), cursor=cursor, move=.53, hold=1.14)
