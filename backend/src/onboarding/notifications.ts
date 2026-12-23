import { createHash } from 'node:crypto';
import type { Application } from './service.js';
export interface OnboardingNotification { id: string; event: string; message: string; at: string; readAt?: string }
const messages: Record<string, string> = {
    'application.created': 'Your business registration has started.',
    'application.submit': 'Your application was submitted. Verification is pending.',
    'review.request_information': 'Your application needs more information. Open it to see what to correct.',
    'review.approve': 'Your sandbox application was approved. Financial services remain restricted.',
    'review.reject': 'Your application was not approved. Open it to review the next steps.',
    'review.suspend': 'Your application is suspended. Financial services remain restricted.',
    'document.rejected': 'A document needs replacement. Open your document checklist.',
    'verification.resubmission_required': 'A verification provider requested resubmission. Open your application to update details or documents.',
    'verification.adverse_change': 'Your verification status changed after a provider update. Review the required actions.',
    'verification.check_failed': 'A verification check did not pass. Open your application for details.',
    'verification.manual_review_required': 'Additional compliance review is required for your application.',
    'verification.provider_update': 'A verification check status was updated.',
};
/** In-app only. No external email, identity values or provider payloads. Audit retains earlier events. */
export function notify(app: Application, event: string) {
    const message = messages[event]; if (!message) return;
    const id = createHash('sha256').update(app.id + ':' + app.version + ':' + event).digest('hex');
    const notifications = app.notifications ?? [];
    if (!notifications.some(n => n.id === id)) app.notifications = [...notifications.slice(-99), { id, event, message, at: app.updated }];
}
