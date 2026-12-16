import { DownloadJob } from '../store'

export interface JobProgressMetrics {
  totalBytes: number
  verifiedBytes: number
  activeBytes: number
  verifiedPercent: number
  combinedPercent: number
  hasActiveOverlay: boolean
  hasSplitTelemetry: boolean
}

/**
 * Separates verified committed bytes from volatile active bytes on unfinished entries
 * without overstating unverified work as completed percentage.
 */
export function getJobProgressMetrics(job: DownloadJob): JobProgressMetrics {
  const totalBytes = job.payloadBytes ?? job.downloadBytes ?? 0

  if (job.status === 'Completed') {
    const completedVerified =
      typeof job.verifiedBytes === 'number' && job.verifiedBytes > 0
        ? job.verifiedBytes
        : (totalBytes > 0 ? totalBytes : (job.downloadedBytes || 0))
    return {
      totalBytes: totalBytes > 0 ? totalBytes : completedVerified,
      verifiedBytes: completedVerified,
      activeBytes: 0,
      verifiedPercent: 100,
      combinedPercent: 100,
      hasActiveOverlay: false,
      hasSplitTelemetry: true,
    }
  }

  if (job.status === 'Cancelled') {
    return {
      totalBytes,
      verifiedBytes: 0,
      activeBytes: 0,
      verifiedPercent: 0,
      combinedPercent: 0,
      hasActiveOverlay: false,
      hasSplitTelemetry: true,
    }
  }

  const hasSplitTelemetry =
    job.verifiedBytes !== undefined ||
    job.activeBytes !== undefined ||
    (job.estimateSource || '').toLowerCase() === 'zip central directory' ||
    job.url.toLowerCase().includes('.zip')

  if (!hasSplitTelemetry) {
    const pct = Math.min(99.9, Math.max(0, job.percent || 0))
    return {
      totalBytes,
      verifiedBytes: job.downloadedBytes || 0,
      activeBytes: 0,
      verifiedPercent: pct,
      combinedPercent: pct,
      hasActiveOverlay: false,
      hasSplitTelemetry: false,
    }
  }

  const verifiedBytes = Math.max(0, job.verifiedBytes ?? 0)
  const activeBytes = Math.max(0, job.activeBytes ?? 0)
  const verifiedPercent =
    totalBytes > 0
      ? Math.min(99.9, Math.max(0, (verifiedBytes / totalBytes) * 100))
      : Math.min(99.9, Math.max(0, job.percent || 0))

  const combinedRaw =
    totalBytes > 0
      ? ((verifiedBytes + activeBytes) / totalBytes) * 100
      : verifiedPercent
  const combinedPercent = Math.min(99.9, Math.max(verifiedPercent, combinedRaw))

  return {
    totalBytes,
    verifiedBytes,
    activeBytes,
    verifiedPercent,
    combinedPercent,
    hasActiveOverlay: activeBytes > 0 && combinedPercent > verifiedPercent,
    hasSplitTelemetry: true,
  }
}
