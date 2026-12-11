// The brand a host puts on the simulator's share card: its name, logo, address, QR code and fonts. The
// library carries none of its own; without one the card is neutral.
import type { WidgetContext } from '../contributions';

/** A font embedded in the card, so a PNG or JPG made from it does not depend on the viewer's fonts. */
export interface ShareFont {
    /** The name the card's text asks for. */
    family: string;
    /** The font file, `woff2`, as base64. */
    woff2: string;
    /** A weight, or a range for a variable font (`'300 700'`). */
    weight?: string;
}

export interface ShareBrand {
    /** Printed beside the mark in the card's header when there is no `logo`. Required: a brand without a name is ignored. */
    name: string;
    /** A line under the name (`a product of …`). */
    endorsement?: string;
    /** The app icon: a complete `<svg>…</svg>` string. */
    mark?: string;
    /** A horizontal logo, symbol and wordmark: a complete `<svg>…</svg>` string. It takes the header's top-left
     *  corner in place of `mark`, `name` and `endorsement`, which the card prints only when this is missing or
     *  not safe SVG. Crop its `viewBox` to the artwork: the card aligns the artwork's left edge with its content. */
    logo?: string;
    /** A large symbol faded into the card's top right corner, which crops it: a complete `<svg>…</svg>` string. The card draws it in its
     *  own colors at low opacity on a dark ground, so a white or light symbol shows as a pale silhouette. */
    watermark?: string;
    /** The address printed in the footer. */
    url?: string;
    /** A QR code for `url`: its modules per side, and its dark modules as a path in module units. */
    qr?: { size: number; path: string };
    fonts?: { sans?: ShareFont; mono?: ShareFont };
}

/** A brand, or a function that returns one (the dialog calls it when it first opens, so fonts and logos need not load at start-up). */
export type ShareCardOption = ShareBrand | (() => ShareBrand | Promise<ShareBrand>);

const isBrand = (value: unknown): value is ShareBrand => typeof value === 'object' && value !== null && typeof (value as ShareBrand).name === 'string' && (value as ShareBrand).name !== '';

/** The brand the option stands for, or null when there is none or it cannot be used: the card then has no brand.
 *  A brand that was given but failed says so on the console, since a plain card otherwise looks like a bug. */
export async function resolveShareBrand(option: ShareCardOption | undefined): Promise<ShareBrand | null> {
    if (option === undefined) return null;
    try {
        const value = typeof option === 'function' ? await option() : option;
        if (isBrand(value)) return value;
        console.warn('[vela] shareCard: the brand has no name, so the share card has no brand.');
    } catch (error) {
        console.warn(`[vela] shareCard: the brand could not be loaded (${error instanceof Error ? error.message : String(error)}), so the share card has no brand.`);
    }
    return null;
}

/** The option the workspace put on the context, like `replay`: a shell without it hands none. */
export function shareCardOf(ctx: WidgetContext): ShareCardOption | undefined {
    return (ctx as WidgetContext & { shareCard?: ShareCardOption }).shareCard;
}
