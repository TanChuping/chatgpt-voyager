"""Export one exchange through Voyager's header menu and open the downloaded HTML."""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect


SETTINGS = {"gvSingleConvExportFormat": "html"}


def center(locator):
    box = locator.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def run(page, shot):
    # Use the host's collapsed navigation layout so the top action bar
    # and the messages both fit in the selection shot.
    page.add_style_tag(content="""
        #demo-side {display:none}
        #demo-page {left:52px}
        #demo-turns, #demo-form {max-width:580px}
        .demo-answer {margin-top:20px; padding:4px 0}
        .gv-export-pick-active .demo-answer {padding-left:50px}
    """)
    page.locator(".demo-answer strong").evaluate_all("items => items.forEach(item => item.remove())")
    trigger = page.locator("[data-gv-export-btn]")
    question = page.locator("[data-user-message-bubble]").first.inner_text()
    answer = page.locator(".demo-answer p").first.inner_text()
    other = page.locator(".demo-answer p").nth(1).inner_text()
    point = center(trigger)
    shot(focus=(812, 243, 1.6), cursor=(970, 146), hold=0.52, move=0)
    menu_focus = (1250, 108, 3.65)
    trigger.hover()
    shot(focus=menu_focus, cursor=point, hold=0.18, move=0.78)
    trigger.click()
    item = page.locator(".gv-export-menu__item").last
    expect(item).to_be_visible()
    shot(focus=menu_focus, cursor=point, click=True, hold=0.34, move=0)
    item.hover()
    point = center(item)
    shot(focus=menu_focus, cursor=point, hold=0.32, move=0.36)
    item.click()
    bar = page.locator(".gv-export-pick-bar")
    expect(bar).to_be_visible()
    shot(focus=menu_focus, cursor=point, click=True, hold=0.1, move=0)
    exchange_focus = (720, 188, 1.98)
    checkbox = page.locator(".gv-export-pick-checkbox")
    point = center(checkbox.first)
    shot(focus=exchange_focus, cursor=point, hold=0.28, move=0.88)
    for index in (0, 1):
        box = checkbox.nth(index)
        point = center(box)
        box.click()
        expect(box).to_have_attribute("aria-pressed", "true")
        page.wait_for_timeout(170)
        shot(focus=exchange_focus, cursor=point, click=True, hold=0.38, move=0.31 if index else 0)
    button = bar.locator(".gv-export-pick-bar__btn--primary")
    point = center(button)
    button.hover()
    button_focus = exchange_focus
    shot(focus=button_focus, cursor=point, hold=0.36, move=0.63)
    with page.expect_download(timeout=12000) as ready:
        button.click()
    download = ready.value
    assert download.suggested_filename.endswith(".html")
    shot(focus=button_focus, cursor=point, click=True, hold=0.28, move=0)
    with TemporaryDirectory() as tmp:
        exported = Path(tmp) / download.suggested_filename
        download.save_as(exported)
        # Frame the downloaded file at a narrow browser width. Its contents
        # and stylesheet remain precisely as written by the exporter.
        preview = Path(tmp) / "preview.html"
        preview.write_text(
            '<!doctype html><html><body style="margin:0">'
            f'<iframe src="{exported.as_uri()}" '
            'style="border:0;display:block;width:456px;height:640px;margin:auto"></iframe>'
            '</body></html>', encoding="utf8",
        )
        page.goto(preview.as_uri())
        doc = page.frame_locator("iframe")
        expect(doc.locator("article")).to_have_count(2)
        content = doc.locator("body").inner_text()
        assert question in content and answer in content and other not in content, content[:200]
        shot(focus=(720, 183, 1.73), cursor=None, hold=0.22, move=0)
        shot(focus=(720, 181, 2.33), cursor=None, hold=1.36, move=0.64)
