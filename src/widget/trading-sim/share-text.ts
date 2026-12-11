// The words on a share card.
import { msg } from '../../core/i18n/message';

export const SHARE_TEXT = {
    title: msg('widget.sim.share.title', 'Backtest result'),
    netLabel: msg('widget.sim.share.netLabel', 'Net result'),
    badgeProfit: msg('widget.sim.share.badgeProfit', 'PROFIT'),
    badgeBreakeven: msg('widget.sim.share.badgeBreakeven', 'BREAKEVEN'),
    badgeLoss: msg('widget.sim.share.badgeLoss', 'LESSON'),
    summary: msg('widget.sim.share.summary', '{count, plural, one {# trade} other {# trades}} · average {avg} per trade'),
    balance: msg('widget.sim.share.balance', 'Balance {start} → {current}'),
    winRate: msg('widget.sim.share.winRate', 'Win rate'),
    wins: msg('widget.sim.share.wins', '{count, plural, one {# win} other {# wins}}'),
    losses: msg('widget.sim.share.losses', '{count, plural, one {# loss} other {# losses}}'),
    breakeven: msg('widget.sim.share.breakeven', '{count} breakeven'),
    ratioLabel: msg('widget.sim.share.ratioLabel', 'Win : loss'),
    drawdownLabel: msg('widget.sim.share.drawdownLabel', 'Max drawdown'),
    winStreakLabel: msg('widget.sim.share.winStreakLabel', 'Winning streak'),
    lossStreakLabel: msg('widget.sim.share.lossStreakLabel', 'Losing streak'),
    promo: msg('widget.sim.share.promo', 'Free backtesting at'),

    button: msg('widget.sim.share.button', 'Share'),
    dialogTitle: msg('widget.sim.share.dialogTitle', 'Share your result'),
    nameLabel: msg('widget.sim.share.nameLabel', 'Your name'),
    namePlaceholder: msg('widget.sim.share.namePlaceholder', '@username'),
    formatLabel: msg('widget.sim.share.formatLabel', 'File type'),
    previewAlt: msg('widget.sim.share.previewAlt', 'Preview of the result card'),
    download: msg('widget.sim.share.download', 'Download'),
    cancel: msg('widget.sim.share.cancel', 'Cancel'),
    failed: msg('widget.sim.share.failed', 'The card could not be created. Try another file type.'),
};
