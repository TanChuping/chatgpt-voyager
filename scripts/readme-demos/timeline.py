"""Preview a question, then follow the timeline's native smooth navigation."""

import re

from playwright.sync_api import expect


SETTINGS = {"gptTimelineEnabled": True, "gptTimelineScrollMode": "flow",
            "gptChatWidth": 35, "gvChatWidthEnabled": True}


def prepare(html):
    # The offline thread mounts all turns with no app-shell virtualizer.
    html = html.replace('id="demo-turns"', 'id="demo-turns" class="group/turn-messages"')
    html = html.replace('</style>', '#demo-turns{width:var(--thread-content-max-width,768px)}</style>', 1)
    return html.replace(' data-app-shell-active-page="true"', "")


def _middle(locator):
    rect = locator.bounding_box()
    return (rect["x"] + rect["width"]/2, rect["y"] + rect["height"]/2)


def run(page, shot):
    dots = page.locator(".timeline-dot")
    expect(dots).to_have_count(6)
    dot = dots.nth(4)
    preview = page.locator(".timeline-tooltip.visible")
    question = dot.get_attribute("aria-label")
    target = page.locator("[data-user-message-bubble]").filter(has_text=question)
    expect(target).not_to_be_in_viewport()
    scroller = page.locator(".thread-scroll-container")
    point = _middle(dot)
    first = (1000, 258, 1.56)
    shot(focus=first, cursor=(1140, 387), hold=.7, move=0)

    dot.hover()
    expect(preview).to_contain_text(question)
    page.wait_for_timeout(220)
    detail = (1260, point[1], 3.8)
    shot(focus=detail, cursor=point, move=.86, hold=1)
    wide = (1035, 424, 1.71)
    shot(focus=wide, cursor=point, move=.75, hold=.15)
    scroller.evaluate("""el => {
        el.demoOffsets = [el.scrollTop];
        el.addEventListener('scroll', () => el.demoOffsets.push(el.scrollTop));
    }""")
    dot.click()
    away = (1360, point[1]-12)
    page.mouse.move(*away)
    expect(preview).to_have_count(0)
    expect(dot).to_have_class(re.compile(r"\bactive\b"))
    expect(target).to_be_in_viewport()
    page.wait_for_timeout(1500)
    end = _middle(target)
    offsets = scroller.evaluate("el => el.demoOffsets")
    assert offsets[-1] - offsets[0] > 400 and len(set(offsets)) >= 4, offsets

    # Replay measured offsets as static DOM states, independent of PNG latency.
    count = min(22, len(offsets))
    for i in range(count):
        offset = offsets[round(i * (len(offsets) - 1)/(count - 1))]
        scroller.evaluate("(el, top) => el.scrollTop = top", offset)
        shot(focus=wide, cursor=(point[0] + (away[0]-point[0])*min(1,i/6),
                                 point[1] + (away[1]-point[1])*min(1,i/6)),
             move=0, hold=.17 if not i else .05, click=(i == 0))
    expect(target).to_be_in_viewport()
    column = page.locator("#demo-turns").bounding_box()
    assert column["width"] < 430, "Extension chat width setting was not applied"
    landing = (column["x"] + column["width"]/2, end[1]+60, 3.1)
    shot(focus=landing, cursor=(end[0]+60, end[1]+38), move=.74, hold=1.35)
