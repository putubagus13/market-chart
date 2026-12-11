// The ChartLab brand on the simulator's share card. The logo, the watermark, the QR code and the fonts load as their own
// chunks, only when the share dialog first opens, so they never weigh on the app's start-up.
import type { ShareBrand } from '../src/widget/trading-sim/share-brand';

export async function loadShareBrand(): Promise<ShareBrand> {
    const [{ LOGO_SVG, WATERMARK_SVG }, { QR }, { SANS, MONO }] = await Promise.all([import('./brand/mark'), import('./brand/qr'), import('./brand/fonts')]);
    return {
        name: 'ChartLab',
        logo: LOGO_SVG,
        watermark: WATERMARK_SVG,
        url: 'chartlab.disatu.xyz',
        qr: QR,
        fonts: { sans: SANS, mono: MONO },
    };
}
