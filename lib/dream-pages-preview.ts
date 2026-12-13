// Float Dream Pages v1 renders its saved replies as escaped text and replaces
// the reader DOM on navigation. Enhance only the displayed AI reply nodes.
const replySelector = '.dt-reader .dt-ai .dt-bubble-text';

export function splitDreamPages(text: string) {
    const parts: { html: boolean; text: string }[] = [];
    // The plugin's own <body> extraction can cut a document before </body>,
    // including its closing Markdown fence. Browsers can still render that HTML.
    const start = /`{3}html\b\s*|<!doctype\s+html\b[^>]*>|<html\b[^>]*>/ig;
    let cursor = 0;
    for (let match = start.exec(text); match; match = start.exec(text)) {
        const fenced = match[0].startsWith('`');
        const from = fenced ? start.lastIndex : match.index;
        const end = fenced ? /`{3}/g : /<\/html\s*>/ig;
        end.lastIndex = start.lastIndex;
        const close = end.exec(text);
        const next = close ? end.lastIndex : text.length;
        const source = text.slice(from, fenced && close ? close.index : next).trim();
        if (/<[a-z][^>]*>/i.test(source)) {
            if (match.index > cursor) parts.push({ html: false, text: text.slice(cursor, match.index) });
            parts.push({ html: true, text: source });
            cursor = next;
        }
        start.lastIndex = next;
    }
    if (cursor < text.length) parts.push({ html: false, text: text.slice(cursor) });
    return parts;
}

function makePreview(source: string) {
    const frame = document.createElement('iframe');
    frame.title = '番外网页预览';
    // Run report-owned scripts only in an opaque-origin sandbox (never allow-same-origin).
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.style.cssText = 'display:block;width:100%;min-width:0;height:54vh;height:54dvh;border:0;border-radius:10px;background:white';
    // Parse inside inert template content. Keep the report's own CSS and inline
    // images while disabling navigation, network resources and script execution.
    const template = document.createElement('template');
    template.innerHTML = source;
    const tree = template.content;
    tree.querySelectorAll('base,meta,link,iframe,object,embed,frame,portal').forEach(node => node.remove());
    tree.querySelectorAll('a,area').forEach(node => {
        node.removeAttribute('href');
        node.removeAttribute('xlink:href');
    });
    const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; navigate-to 'none'";
    frame.srcdoc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;overflow-wrap:anywhere}img,svg{max-width:100%}</style></head><body>${template.innerHTML}</body></html>`;
    return frame;
}

function renderReport(source: string) {
    const box = document.createElement('div');
    box.style.cssText = 'margin:10px 0;white-space:normal;font:13px/1.5 system-ui,sans-serif';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px';
    const preview = makePreview(source);
    preview.loading = 'lazy';
    const raw = document.createElement('pre');
    raw.hidden = true;
    raw.textContent = source;
    raw.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:54vh;overflow:auto;font-size:12px;user-select:text';
    function button(label: string) {
        const el = document.createElement('button');
        el.type = 'button';
        el.textContent = label;
        el.style.cssText = 'font-size:13px;padding:8px 12px;border-radius:12px;background:#fff;color:#514a50;border:1px solid #ddd';
        return el;
    }
    const switchView = button('查看源码');
    switchView.onclick = () => {
        raw.hidden = !raw.hidden;
        preview.style.display = raw.hidden ? 'block' : 'none';
        switchView.textContent = raw.hidden ? '查看源码' : '返回预览';
    };
    const expand = button('全屏阅读');
    expand.onclick = () => {
        const dialog = document.createElement('dialog');
        dialog.style.cssText = 'position:fixed;inset:0;margin:0;width:100%;height:100%;max-width:none;max-height:none;background:white;box-sizing:border-box;border:0;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px);overflow:hidden';
        const back = button('‹ 返回番外');
        back.style.margin = '8px 12px';
        back.onclick = () => dialog.close();
        const full = preview.cloneNode(false) as HTMLIFrameElement;
        full.loading = 'eager';
        full.srcdoc = preview.srcdoc;
        full.style.cssText = 'display:block;width:100%;height:calc(100% - 56px);border:0';
        dialog.append(back, full);
        box.append(dialog);
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        dialog.showModal();
    };
    bar.append(expand, switchView);
    box.append(bar, preview, raw);
    return box;
}

/** Limit observation to this one plugin's modal, never the chat history or editor. */
export function attachDreamPagesPreview(container: HTMLElement): () => void {
    const seen = new WeakSet<Element>();
    const enhance = () => {
        container.querySelectorAll<HTMLElement>(replySelector).forEach(reply => {
            if (seen.has(reply) || reply.childElementCount) return;
            const text = reply.textContent || '';
            if (!text) return;
            seen.add(reply);
            const parts = splitDreamPages(text);
            if (!parts.some(part => part.html)) return;
            try {
                const fragment = document.createDocumentFragment();
                for (const part of parts) {
                    fragment.append(part.html ? renderReport(part.text) : document.createTextNode(part.text));
                }
                reply.replaceChildren(fragment);
            } catch {
                // Preserve the readable original if this browser cannot build the preview.
                return;
            }
        });
    };
    enhance();
    const observer = new MutationObserver(enhance);
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
}
