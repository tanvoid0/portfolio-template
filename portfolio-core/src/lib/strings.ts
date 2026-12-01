/**
 * Every word of chrome on the pages this package owns.
 *
 * These pages are shared whatever the site looks like (the access page, the
 * token-gated record, the two error pages), so their copy cannot live in a
 * site's `data/ui.ts`. It lives here instead, and each profile's
 * `data/locales.ts` decides which of these languages actually render: `<T>`
 * only emits the variants for locales the site declares, so a language a site
 * does not declare is simply unused.
 *
 * Adding a locale to a profile that this file does not carry is not an error:
 * `t()` falls back to the first variant present, so the page renders in the
 * wrong language rather than not at all, and the gap shows up in the
 * dashboard's translation panel.
 *
 * The dashboard is deliberately absent. It is the owner's own tool, read by
 * one person who chose the language of their own repository, and translating
 * an admin surface buys nothing.
 */

import type { L10n } from './i18n';

export const strings = {
  confidential: { en: 'Confidential', de: 'Vertraulich', zh: '机密' },
  privacyNotice: { en: 'privacy notice', de: 'Datenschutzerklärung', zh: '隐私声明' },
  returnToProfile: { en: 'Return to profile', de: 'Zurück zum Profil', zh: '返回主页' },

  notFound: {
    title: { en: 'Page not found', de: 'Seite nicht gefunden', zh: '页面不存在' },
    description: {
      en: 'This page does not exist.',
      de: 'Diese Seite existiert nicht.',
      zh: '此页面不存在。',
    },
    heading: { en: 'Not in the record', de: 'Nicht im Nachweis enthalten', zh: '不在记录中' },
    body: {
      en: 'That page is not part of this record. It may have been moved, or the link may be incomplete.',
      de: 'Diese Seite gehört nicht zu diesem Nachweis. Möglicherweise wurde sie verschoben oder der Link ist unvollständig.',
      zh: '该页面不属于此记录。它可能已被移动，或者链接不完整。',
    },
  },

  serverError: {
    title: { en: 'Something went wrong', de: 'Etwas ist schiefgelaufen', zh: '出了点问题' },
    description: {
      en: 'This page could not be served.',
      de: 'Diese Seite konnte nicht ausgeliefert werden.',
      zh: '此页面无法显示。',
    },
    heading: { en: 'Unavailable', de: 'Nicht verfügbar', zh: '暂时无法使用' },
    body: {
      en: 'This page could not be served. Nothing you did caused it, and no access link has been spent; try again in a moment.',
      de: 'Diese Seite konnte nicht ausgeliefert werden. Es liegt nicht an Ihnen, und es wurde kein Zugangslink verbraucht; bitte versuchen Sie es gleich noch einmal.',
      zh: '此页面无法显示。这不是您造成的，也没有消耗任何访问链接；请稍后再试。',
    },
    report: { en: 'Report it', de: 'Melden', zh: '报告问题' },
    reportSubject: { en: 'Website error', de: 'Fehler auf der Website', zh: '网站错误' },
  },

  access: {
    title: {
      en: 'Detailed record: access required',
      de: 'Ausführlicher Nachweis: Zugang erforderlich',
      zh: '详细记录：需要访问权限',
    },
    description: {
      en: 'Private professional record. Access by issued link only.',
      de: 'Privater beruflicher Nachweis. Zugang nur über einen ausgestellten Link.',
      zh: '私密职业记录。仅可通过已签发的链接访问。',
    },
    logoSub: { en: 'Detailed record', de: 'Ausführlicher Nachweis', zh: '详细记录' },

    verifying: { en: 'Verifying access token', de: 'Zugangstoken wird geprüft', zh: '正在验证访问令牌' },

    denied: { en: 'Access denied', de: 'Zugang verweigert', zh: '访问被拒绝' },
    deniedHeading: { en: 'Record unavailable', de: 'Nachweis nicht verfügbar', zh: '记录不可用' },
    requestNewLink: { en: 'Request a new link', de: 'Neuen Link anfordern', zh: '申请新链接' },
    requestSubject: {
      en: 'Detailed record access link request',
      de: 'Anfrage: Zugangslink zum ausführlichen Nachweis',
      zh: '申请详细记录访问链接',
    },
    viewPublic: { en: 'View public profile', de: 'Öffentliches Profil ansehen', zh: '查看公开主页' },
    mailtoFallback: {
      en: 'Button not working? Email {email} directly.',
      de: 'Schaltfläche ohne Wirkung? Schreiben Sie direkt an {email}.',
      zh: '按钮无效？请直接发送邮件至 {email}。',
    },

    granted: { en: 'Access granted', de: 'Zugang gewährt', zh: '已获得访问权限' },
    grantedHeading: { en: 'Detailed record', de: 'Ausführlicher Nachweis', zh: '详细记录' },
    releasedTo: { en: 'Released to', de: 'Freigegeben für', zh: '已向以下对象开放' },
    savePdf: { en: 'Save as PDF', de: 'Als PDF speichern', zh: '保存为 PDF' },
    issued: { en: 'Issued', de: 'Ausgestellt', zh: '签发时间' },
    expires: { en: 'Expires', de: 'Gültig bis', zh: '有效期至' },
    viewsRemaining: { en: 'Views remaining', de: 'Verbleibende Aufrufe', zh: '剩余查看次数' },
    noExpiry: { en: 'No expiry', de: 'Unbefristet', zh: '不设期限' },
    unlimited: { en: 'Unlimited', de: 'Unbegrenzt', zh: '不限次数' },

    footerNote: {
      en: 'Confidential, issued for a specific recruitment process',
      de: 'Vertraulich, ausgestellt für ein bestimmtes Auswahlverfahren',
      zh: '机密，仅为特定招聘流程签发',
    },
    cookieNote: {
      en: 'This session is held by one strictly necessary cookie, set when you opened your link. It expires within 12 hours and is used for nothing but keeping this record open. No analytics, advertising or tracking cookies are set anywhere on this site. See the {privacy}.',
      de: 'Diese Sitzung wird durch ein einziges technisch notwendiges Cookie gehalten, das beim Öffnen Ihres Links gesetzt wurde. Es läuft binnen 12 Stunden ab und dient ausschließlich dazu, diesen Nachweis geöffnet zu halten. Auf dieser Website werden keinerlei Analyse-, Werbe- oder Tracking-Cookies gesetzt. Siehe die {privacy}.',
      zh: '本次会话由一个严格必要的 Cookie 维持，它在您打开链接时设置，12 小时内失效，仅用于保持此记录处于打开状态。本网站不设置任何分析、广告或跟踪 Cookie。请参阅{privacy}。',
    },

    /* Messages the client script shows in place of the record. */
    unreachable: {
      en: 'Could not reach the record service. Please check your connection and try again.',
      de: 'Der Nachweis-Dienst ist nicht erreichbar. Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
      zh: '无法连接到记录服务。请检查您的网络连接后重试。',
    },
    openYourLink: {
      en: 'Please open the access link you were sent.',
      de: 'Bitte öffnen Sie den Zugangslink, den Sie erhalten haben.',
      zh: '请打开您收到的访问链接。',
    },
  },

  /* /r/<code> — where an issued link lands, before anything is opened. */
  redeem: {
    title: { en: 'Detailed record: access', de: 'Ausführlicher Nachweis: Zugang', zh: '详细记录：访问' },
    subtitle: {
      en: '{name}: detailed record',
      de: '{name}: ausführlicher Nachweis',
      zh: '{name}：详细记录',
    },
    headingDenied: { en: 'Record unavailable', de: 'Nachweis nicht verfügbar', zh: '记录不可用' },
    headingOpen: {
      en: 'Open the detailed record',
      de: 'Ausführlichen Nachweis öffnen',
      zh: '打开详细记录',
    },
    headingVerify: { en: 'Verify your identity', de: 'Identität bestätigen', zh: '验证您的身份' },

    /* Why a link will not open. The API answers in one language — the site's
       base locale — so these are resolved server-side rather than rendered as
       pairs; see the note at the top of `[code].astro`. */
    expired: {
      en: 'This access link has expired. Please request a new one.',
      de: 'Dieser Zugangslink ist abgelaufen. Bitte fordern Sie einen neuen an.',
      zh: '此访问链接已过期，请重新申请。',
    },
    revoked: {
      en: 'This access link has been revoked.',
      de: 'Dieser Zugangslink wurde widerrufen.',
      zh: '此访问链接已被撤销。',
    },
    exhausted: {
      en: 'This access link has reached its view limit.',
      de: 'Dieser Zugangslink hat sein Aufruflimit erreicht.',
      zh: '此访问链接已达到查看次数上限。',
    },
    unknown: {
      en: 'This access link is not valid.',
      de: 'Dieser Zugangslink ist ungültig.',
      zh: '此访问链接无效。',
    },
    rateLimited: {
      en: 'Too many attempts from this connection. Please wait a minute and try again.',
      de: 'Zu viele Versuche von dieser Verbindung. Bitte warten Sie eine Minute und versuchen Sie es erneut.',
      zh: '来自此连接的尝试过于频繁，请稍等一分钟后重试。',
    },
    verificationUnavailable: {
      en: 'This link needs email verification, which is not available right now. Please request a new link.',
      de: 'Dieser Link erfordert eine E-Mail-Verifizierung, die derzeit nicht verfügbar ist. Bitte fordern Sie einen neuen Link an.',
      zh: '此链接需要邮箱验证，但该功能当前不可用。请申请新的链接。',
    },

    issuedTo: {
      en: 'This link was issued to {org}. Opening it counts as one view.',
      de: 'Dieser Link wurde für {org} ausgestellt. Das Öffnen zählt als ein Aufruf.',
      zh: '此链接为 {org} 签发。打开一次即计为一次查看。',
    },
    cookieOpen: {
      en: 'Opening the record sets one cookie on this device. It holds nothing but a signed reference to this link, so the record stays open while you read it and the access token stops travelling in the address bar. It expires within 12 hours, is never sent anywhere else, and is not used for analytics, advertising or tracking of any kind. There is nothing to accept or decline: without it the record cannot be shown, and closing this page instead sets nothing at all. Full detail in the {privacy}.',
      de: 'Beim Öffnen des Nachweises wird ein Cookie auf diesem Gerät gesetzt. Es enthält nichts als eine signierte Referenz auf diesen Link, damit der Nachweis während des Lesens geöffnet bleibt und das Zugangstoken nicht länger in der Adresszeile mitgeführt wird. Es läuft binnen 12 Stunden ab, wird nirgendwo anders hin übertragen und dient weder Analyse noch Werbung noch Tracking. Es gibt nichts zu akzeptieren oder abzulehnen: ohne dieses Cookie kann der Nachweis nicht angezeigt werden, und wer die Seite stattdessen schließt, setzt gar nichts. Alle Einzelheiten in der {privacy}.',
      zh: '打开记录会在本设备上设置一个 Cookie。它仅包含指向此链接的签名引用，使记录在您阅读期间保持打开，并让访问令牌不再出现在地址栏中。该 Cookie 将在 12 小时内失效，不会被发送到其他任何地方，也不用于分析、广告或跟踪。这里没有需要同意或拒绝的选项：没有它就无法显示记录；直接关闭此页面则不会设置任何内容。详见{privacy}。',
    },
    openCta: {
      en: 'Agree and open the record',
      de: 'Zustimmen und Nachweis öffnen',
      zh: '同意并打开记录',
    },
    notExpecting: {
      en: 'Not expecting this? Close the page; nothing is stored and no view is counted.',
      de: 'Damit nicht gerechnet? Schließen Sie die Seite; es wird nichts gespeichert und kein Aufruf gezählt.',
      zh: '并非您所预期？直接关闭页面即可，不会存储任何内容，也不会计入查看次数。',
    },

    verifyLead: {
      en: 'This link was issued to a single address. Enter it below and a {minutes}-minute code will be sent there.',
      de: 'Dieser Link wurde für eine einzige Adresse ausgestellt. Geben Sie sie unten ein; ein {minutes} Minuten gültiger Code wird dorthin gesendet.',
      zh: '此链接仅向一个邮箱地址签发。请在下方输入该地址，我们会发送一个有效期 {minutes} 分钟的验证码。',
    },
    emailLabel: { en: 'Email address', de: 'E-Mail-Adresse', zh: '邮箱地址' },
    codeLabel: { en: 'Verification code', de: 'Bestätigungscode', zh: '验证码' },
    cookieVerify: {
      en: 'Once the code is accepted, one cookie is set on this device so the record stays open while you read it. It expires within 12 hours and is not used for analytics, advertising or tracking. Your address is only compared against the one this link was issued to; it is not stored anywhere new. Full detail in the {privacy}.',
      de: 'Sobald der Code angenommen ist, wird ein Cookie auf diesem Gerät gesetzt, damit der Nachweis während des Lesens geöffnet bleibt. Es läuft binnen 12 Stunden ab und dient weder Analyse noch Werbung noch Tracking. Ihre Adresse wird ausschließlich mit derjenigen verglichen, für die dieser Link ausgestellt wurde; sie wird nirgendwo neu gespeichert. Alle Einzelheiten in der {privacy}.',
      zh: '验证码通过后，本设备会设置一个 Cookie，使记录在您阅读期间保持打开。它将在 12 小时内失效，不用于分析、广告或跟踪。您的邮箱地址仅用于与该链接签发的地址进行比对，不会被另行存储。详见{privacy}。',
    },
    sendCode: { en: 'Send me a code', de: 'Code zusenden', zh: '发送验证码' },
    openRecord: { en: 'Open the record', de: 'Nachweis öffnen', zh: '打开记录' },
    notYourAddress: {
      en: 'Not your address? The link was issued to someone else; email {email} for one of your own.',
      de: 'Nicht Ihre Adresse? Der Link wurde für jemand anderen ausgestellt; schreiben Sie an {email}, um einen eigenen zu erhalten.',
      zh: '不是您的邮箱？该链接是为他人签发的；请发送邮件至 {email} 申请属于您的链接。',
    },
    genericError: {
      en: 'Something went wrong. Please try again.',
      de: 'Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut.',
      zh: '出了点问题，请重试。',
    },
    verifyUnreachable: {
      en: 'Could not reach the verification service. Please check your connection.',
      de: 'Der Verifizierungsdienst ist nicht erreichbar. Bitte prüfen Sie Ihre Verbindung.',
      zh: '无法连接到验证服务，请检查您的网络连接。',
    },
  },
} as const satisfies Record<string, unknown>;

/** Fills `{name}` placeholders. Word order moves between languages. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => String(values[key] ?? match));
}

export type SharedStrings = typeof strings;
export type SharedString = L10n;

export default strings;
