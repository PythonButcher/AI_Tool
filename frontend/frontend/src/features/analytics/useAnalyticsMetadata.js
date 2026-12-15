import { useEffect, useState } from 'react';
import { defaultAnalysis, queryAnalytics } from './analyticsModel';

export default function useAnalyticsMetadata(source, attachments) {
  const signature = source ? JSON.stringify(source) : '';
  const [metadata, setMetadata] = useState(null);

  useEffect(() => {
    if (!signature) return undefined;
    const controller = new AbortController();
    queryAnalytics(defaultAnalysis(JSON.parse(signature)), attachments, { signal: controller.signal, metadataOnly: true })
      .then(data => {
        if (!controller.signal.aborted) setMetadata({ signature, attachments, fields: data.fields, metrics: data.metrics });
      })
      .catch(failure => {
        if (!controller.signal.aborted) setMetadata({ signature, attachments, error: failure.message });
      });
    return () => controller.abort();
  }, [signature, attachments]);

  return metadata?.signature === signature && metadata.attachments === attachments ? metadata : null;
}
