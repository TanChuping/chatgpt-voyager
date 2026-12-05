import base64
import re
from pathlib import Path

from playwright.sync_api import expect


LATEX = r"t = \frac{4.5}{3.6} = 1.25\,\mathrm{h}"
SETTINGS = {"gvFormulaCopyFormat": "latex"}
KATEX = Path(__file__).resolve().parents[2] / "node_modules" / "katex" / "dist"


def install_formula(page):
    def inline_font(match):
        font = (KATEX / match.group(1)).read_bytes()
        data = base64.b64encode(font).decode("ascii")
        return f'src:url("data:font/woff2;base64,{data}") format("woff2")'

    css = (KATEX / "katex.min.css").read_text(encoding="utf-8")
    css = re.sub(r"src:url\((fonts/[^)]+\.woff2)\)[^;}]*", inline_font, css)
    page.add_style_tag(content=css)
    page.add_script_tag(path=str(KATEX / "katex.min.js"))
    page.locator("[data-user-message-bubble]").last.evaluate(
        "(message) => message.textContent = '这条路线走多久？'"
    )
    answer = page.locator('[data-message-author-role="assistant"] .markdown').last
    answer.evaluate(
        """(answer, latex) => {
            const intro = document.createElement('p');
            intro.textContent = '全程 4.5 公里，时速 3.6 公里。';
            const math = document.createElement('div');
            math.id = 'demo-walking-time';
            math.style.width = '210px';
            katex.render(latex, math, {displayMode: true, throwOnError: true});
            const details = document.createElement('p');
            details.textContent = '步行约 1 小时 15 分钟。';
            answer.replaceChildren(intro, math, details);
        }""",
        LATEX,
    )
    page.evaluate("document.fonts.ready")


def center(locator):
    box = locator.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def run(page, shot):
    install_formula(page)
    formula = page.locator("#demo-walking-time .katex-html")
    composer = page.locator("#prompt-textarea")
    page.locator('.thread-scroll-container').evaluate(
        "(container) => container.scrollTop = container.scrollHeight"
    )
    x, y = center(formula)
    left = formula.bounding_box()["x"]
    # Click the right edge of the display so Voyager's success toast sits beside it.
    point = (x + 98, y)
    intro = (center(composer)[0]+25, y, 1.68)
    detail = (left + 154, y, 3.55)
    near = (x + 216, y + 38)
    page.mouse.move(*near)
    shot(focus=intro, cursor=near, hold=0.65, move=0)
    shot(focus=detail, cursor=near, hold=0.42, move=0.82)
    page.mouse.move(*point)
    page.wait_for_timeout(200)
    shot(focus=detail, cursor=point, hold=0.25, move=0.34)
    page.mouse.click(*point)
    toast = page.locator(".gv-copy-toast-show.gv-copy-toast-success")
    expect(toast).to_be_visible(timeout=2000)
    copied_formula = page.evaluate("navigator.clipboard.readText()")
    assert copied_formula == f"$${LATEX}$$"
    page.wait_for_timeout(350)
    shot(focus=detail, cursor=point, click=True, hold=1.05, move=0)

    expect(toast).to_be_hidden(timeout=5500)
    box = composer.bounding_box()
    cy = box['y'] + box['height'] / 2
    point = (box['x'] + 12, cy)
    composer_focus = (box['x'] + 137, cy - 55, 2.95)
    page.mouse.move(*point)
    page.wait_for_timeout(200)
    shot(focus=composer_focus, cursor=point, hold=0.3, move=0.78)
    page.mouse.click(*point)
    shot(focus=composer_focus, cursor=point, click=True, hold=0.24, move=0)
    point = (box['x'] + 335, cy - 38)
    page.mouse.move(*point)
    page.keyboard.insert_text(copied_formula)
    assert composer.inner_text() == copied_formula
    shot(focus=composer_focus, cursor=point, hold=1.4, move=0.35)
