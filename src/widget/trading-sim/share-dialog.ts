// The Share dialog: a name to type, a file type to pick, a live preview of the card, and the file
// to take away. The card is built once per keystroke and shown through the same SVG the download uses.
import type { WidgetContext } from '../contributions';
import { injectChromeStyles } from '../../ui/chromeStyles';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import { createButton } from '@luxalgo/vela-ui/button';
import { createDialog } from '@luxalgo/vela-ui/dialog';
import { createInput } from '@luxalgo/vela-ui/input';
import { createToggleGroup } from '@luxalgo/vela-ui/toggle-group';
import { downloadBlob } from './download';
import { buildShareModel, type ShareInput } from './share-model';
import { resolveShareBrand, type ShareCardOption } from './share-brand';
import { normalizeShareName, shareNameOf } from './share-name';
import { FORMAT_MIME, cardFileName, renderCardFile, type RasterDeps, type ShareFormat } from './share-raster';
import { renderShareSvg } from './share-svg';
import { SHARE_TEXT } from './share-text';

const STYLE_ID = 'vela-widget-sim-share';
const CSS = css`@layer vela.chrome {

.vela-sim-share-body:where(:not([hidden])) { display: flex; flex-direction: column; gap: 14px; }
.vela-sim-share-row:where(:not([hidden])) { display: flex; flex-direction: column; gap: 6px; }
.vela-sim-share-label { color: ${t.fg.muted}; }
/* A larger panel than the kit's default (560px, 70% of the window), so the card reads well; the mobile layout keeps filling the shell. */
.vela-sim-share-dialog:not(:is([data-layout='mobile'] *)) { min-width: min(420px, 94vw); max-width: min(94vw, 640px); max-height: 88vh; }
/* The panel stops at 88% of the window; the preview takes what is left under the two fields and over the buttons. */
.vela-sim-share-preview { display: block; flex: none; align-self: center; height: clamp(200px, calc(88vh - 270px), 480px); max-width: 100%; aspect-ratio: 4 / 5; object-fit: contain; border-radius: ${t.radius.md}; background: ${t.bg}; }
.vela-sim-share-actions:where(:not([hidden])) { display: flex; justify-content: flex-end; gap: 8px; }

}`;

const FORMATS: readonly ShareFormat[] = ['png', 'jpg', 'svg'];

export interface ShareDialogOptions {
    input: ShareInput;
    brand: ShareCardOption | undefined;
    /** Test seams: how the card is drawn, what day it is, and how the file reaches the user. */
    deps?: { raster?: RasterDeps; now?: () => Date; download?: (filename: string, blob: Blob) => void };
}

export interface ShareDialogHandle {
    el: HTMLElement;
    close(): void;
}

/** Resolves once the brand has loaded and the dialog is on screen. A brand that fails to load gives a neutral card. */
export async function openShareDialog(ctx: WidgetContext, options: ShareDialogOptions): Promise<ShareDialogHandle> {
    const brand = await resolveShareBrand(options.brand);
    const tr = ctx.i18n;
    const doc = ctx.host.ownerDocument;
    const store = shareNameOf(ctx);
    const now = options.deps?.now ?? ((): Date => new Date());
    const deliver = options.deps?.download ?? ((filename: string, blob: Blob): void => downloadBlob(doc, filename, blob));
    injectChromeStyles(STYLE_ID, CSS);

    let svg = '';
    let previewUrl = '';
    let format: ShareFormat = 'png';
    let busy = false;
    let closed = false;

    const field = createInput({ defaultValue: store.get(), placeholder: tr.t(SHARE_TEXT.namePlaceholder) });
    field.input.dataset.field = 'name';
    field.input.autocomplete = 'off';
    field.input.spellcheck = false;
    field.input.setAttribute('aria-label', tr.t(SHARE_TEXT.nameLabel));

    const formats = createToggleGroup({
        items: FORMATS.map((value) => ({ value, label: value.toUpperCase() })),
        size: 'sm',
        label: tr.t(SHARE_TEXT.formatLabel),
        defaultValue: format,
        onValueChange: (value) => {
            // The group lets the chosen option be turned off; a file type is always chosen.
            const next = FORMATS.find((f) => f === value);
            if (next) format = next;
            else formats.setValue(format);
        },
    });
    formats.el.querySelectorAll<HTMLElement>('[data-slot="toggle-group-item"]').forEach((item, i) => (item.dataset.format = FORMATS[i]));

    const preview = Object.assign(doc.createElement('img'), { className: 'vela-sim-share-preview', alt: tr.t(SHARE_TEXT.previewAlt) });
    preview.dataset.part = 'preview';

    const build = (square: boolean): string => renderShareSvg(buildShareModel(ctx, options.input, normalizeShareName(field.input.value), brand), brand, { square });
    const refresh = (): void => {
        svg = build(false);
        const next = URL.createObjectURL(new Blob([svg], { type: FORMAT_MIME.svg }));
        preview.src = next;
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = next;
    };
    field.input.addEventListener('input', refresh);

    const row = (label: string, control: HTMLElement): HTMLElement => {
        const el = doc.createElement('div');
        el.className = 'vela-sim-share-row';
        el.append(Object.assign(doc.createElement('span'), { className: 'vela-sim-share-label', textContent: label }), control);
        return el;
    };
    const body = doc.createElement('div');
    body.className = 'vela-sim-share-body';
    body.append(row(tr.t(SHARE_TEXT.nameLabel), field.el), row(tr.t(SHARE_TEXT.formatLabel), formats.el), preview);

    const close = (): void => {
        if (closed) return;
        closed = true;
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        dialog.destroy();
    };

    const download = createButton({ text: tr.t(SHARE_TEXT.download), onClick: () => void run() });
    download.el.dataset.action = 'download';
    const cancel = createButton({ text: tr.t(SHARE_TEXT.cancel), variant: 'outline', onClick: close });
    cancel.el.dataset.action = 'cancel';
    const actions = doc.createElement('div');
    actions.className = 'vela-sim-share-actions';
    actions.append(cancel.el, download.el);

    async function run(): Promise<void> {
        if (busy) return;
        busy = true;
        download.setDisabled(true);
        let file: Blob | null = null;
        try {
            // A JPG cannot be transparent, so its card has square corners instead of corners filled with a color.
            file = await renderCardFile(format === 'jpg' ? build(true) : svg, format, options.deps?.raster);
        } catch {
            ctx.toast(tr.t(SHARE_TEXT.failed), 'error');
        }
        busy = false;
        if (closed) return;
        if (!file) {
            download.setDisabled(false);
            return;
        }
        store.set(field.input.value);
        deliver(cardFileName(format, now()), file);
        close();
    }

    const dialog = createDialog({
        title: tr.t(SHARE_TEXT.dialogTitle),
        content: body,
        footer: actions,
        host: ctx.host,
        className: 'vela-sim-share-dialog',
        initialFocusEl: () => field.input,
        onOpenChange: (open) => {
            if (!open) close();
        },
    });
    refresh();
    dialog.show();
    return { el: dialog.panel, close };
}
