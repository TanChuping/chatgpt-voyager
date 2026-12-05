"""Select, annotate, and reopen the saved note from the highlighted passage."""

from playwright.sync_api import expect


SETTINGS = {"textHighlightsEnabled": True, "gvQuoteReplyEnabled": False}
QUOTE = "把最后一站留给日落。"
NOTE = "提前到石桥拍照。"


def _center(locator):
    bounds = locator.bounding_box()
    assert bounds, f"Missing bounds for {locator}"
    return bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2


def _selection(paragraph):
    return paragraph.evaluate(
        """(paragraph, quote) => {
            const range = document.createRange();
            const start = paragraph.firstChild.textContent.indexOf(quote);
            range.setStart(paragraph.firstChild, start);
            range.setEnd(paragraph.firstChild, start + quote.length);
            const rect = range.getBoundingClientRect();
            const y = rect.top + rect.height / 2;
            return {from: [rect.left + 1, y], to: [rect.right - 1, y]};
        }""",
        QUOTE,
    )


def run(page, shot):
    paragraph = page.locator('[data-message-author-role="assistant"] p').first
    paragraph.evaluate(
        """(paragraph, quote) => {
            paragraph.textContent = '上午逛老街，午后沿河走。' + quote;
        }""", QUOTE
    )
    paragraph.scroll_into_view_if_needed()
    selection = _selection(paragraph)
    start, end = selection["from"], selection["to"]
    sentence_x = (start[0] + end[0]) / 2
    sentence_focus = (start[0], start[1] + 19, 3.1)

    near = (start[0] - 25, start[1] + 20)
    page.mouse.move(*near)
    shot(focus=(_center(paragraph)[0], 325, 1.55), cursor=near, hold=0.65, move=0)
    page.mouse.move(*start)
    shot(focus=sentence_focus, cursor=tuple(start), hold=0.16, move=0.72)

    page.mouse.down()
    for index in range(1, len(QUOTE) + 1):
        progress = index / len(QUOTE)
        tip = (start[0] + (end[0] - start[0]) * progress, end[1])
        page.mouse.move(*tip, steps=4)
        shot(focus=sentence_focus, cursor=tip, hold=0.06, move=0)
    page.mouse.up()

    chip = page.locator(".gv-hl-chip")
    expect(chip).to_be_visible()
    quote = page.evaluate("window.getSelection().toString()")
    assert quote == QUOTE, f"Unexpected text selection: {quote!r}"
    expect(page.locator(".gv-quote-reply-button")).to_have_count(0)
    page.wait_for_timeout(160)
    shot(focus=sentence_focus, cursor=tuple(end), hold=0.38, move=0)

    chip.hover()
    point = _center(chip)
    shot(focus=sentence_focus, cursor=point, hold=0.12, move=0.24)
    chip.click()
    editor = page.locator(".gv-hl-card")
    expect(editor).to_be_visible()
    page.wait_for_timeout(160)
    shot(focus=sentence_focus, cursor=point, hold=0.26, move=0, click=True)

    note_toggle = editor.locator(".gv-hl-note-toggle")
    note_toggle.hover()
    point = _center(note_toggle)
    shot(focus=sentence_focus, cursor=point, hold=0.1, move=0.22)
    note_toggle.click()
    note = editor.locator(".gv-hl-note")
    expect(note).to_be_focused()
    shot(focus=sentence_focus, cursor=point, hold=0.18, move=0, click=True)
    for character in NOTE:
        page.keyboard.insert_text(character)
        shot(focus=sentence_focus, cursor=point, hold=0.1, move=0)
    expect(note).to_have_value(NOTE)

    save = editor.locator(".gv-hl-save")
    save.hover()
    point = _center(save)
    shot(focus=sentence_focus, cursor=point, hold=0.16, move=0.22)
    save.click()
    expect(editor).not_to_be_visible()
    saved = page.evaluate(
        """note => {
            const key = 'gptTextHighlights:' + location.pathname.split('/').pop();
            return JSON.parse(localStorage.getItem(key) || '[]').find(item => item.note === note);
        }""",
        NOTE,
    )
    assert saved and saved["quote"] == quote
    assert page.evaluate("CSS.highlights.get('gv-text-yellow').size") == 1
    shot(focus=sentence_focus, cursor=point, hold=0.55, move=0, click=True)

    # Reopen the saved annotation directly from the highlighted text.
    point = (start[0] + 5, start[1])
    page.mouse.move(*point)
    shot(focus=sentence_focus, cursor=point, hold=0.16, move=0.3)
    page.mouse.click(*point)
    expect(note).to_have_value(NOTE)
    page.wait_for_timeout(160)
    shot(focus=sentence_focus, cursor=point, hold=0.28, move=0, click=True)
    point = (start[0] - 24, start[1] + 61)
    page.mouse.move(*point)
    shot(focus=sentence_focus, cursor=point, hold=1.15, move=0.28)
