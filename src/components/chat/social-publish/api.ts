'use client'

/**
 * The server calls the Schedule sheet and bubble use, in one object so a
 * preview harness or the native shell can stand in for them. The app uses the
 * server actions as they are.
 */

import {
  openPublishSheet, savePublish, generatePublishCopy, cancelPublishDelivery, retryPublishDelivery,
  markDeliveryPostedManually, publishStatusForMessages,
} from '@/app/(dashboard)/dashboard/chat/social-publish-actions'

export const publishApi = {
  openPublishSheet, savePublish, generatePublishCopy, cancelPublishDelivery, retryPublishDelivery,
  markDeliveryPostedManually, publishStatusForMessages,
}

export type PublishApi = typeof publishApi
