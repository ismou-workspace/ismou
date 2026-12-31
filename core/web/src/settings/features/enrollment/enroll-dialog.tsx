import { useUndoable } from '@ismou-workspace/app-react';
import { AppManifestSchema, WebUrlSchema } from '@ismou-workspace/contracts';
import type {
  EnrollmentRequest,
  EnrollmentReview,
  EnrollmentWarningCode,
} from '@ismou-workspace/core-contracts';
import { useSharedMessages } from '@ismou-workspace/translations/react';
import { AppWarnings, Button, Dialog, Facts, Field, TextArea } from '@ismou-workspace/ui';
import { ApiError } from '@ismou-workspace/web-kit';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../../translations';
import { enrollApp, reviewEnrollment } from '../../api/admin.api';
import { useAppsChanged, useEnrolledApps } from '../../api/use-admin';

/** What was reviewed, to be added as it is. */
interface Reviewed {
  request: EnrollmentRequest;
  review: EnrollmentReview;
}

class Refused extends Error {}

/** What adding it would do: the risks first, then what it is. */
function Summary({ reviewed }: { reviewed: Reviewed }) {
  const t = useMessages().admin.enroll;
  const apps = useEnrolledApps().data?.apps;
  const { manifest, warnings } = reviewed.review;
  const replaced = apps?.find(({ id }) => id === manifest.id)?.name ?? manifest.id;
  const words: Record<EnrollmentWarningCode, [string, string]> = {
    insecure_transport: [t.insecure, t.insecureText],
    sensitive_permissions: [t.sensitive, t.sensitiveText],
    any_type_permissions: [t.anyType, t.anyTypeText],
    replaces_enrolled_app: [t.replaces, t.replacesText(replaced)],
    asks_settings: [t.settings, t.settingsText],
  };
  return (
    <>
      <AppWarnings
        warnings={warnings.map((code) => ({
          id: code,
          title: words[code][0],
          text: words[code][1],
        }))}
      />
      <Facts
        facts={[
          { id: 'identifier', name: t.identifier, value: manifest.id },
          { id: 'address', name: t.address, value: manifest.url },
        ]}
      />
    </>
  );
}

/**
 * Add an app hosted elsewhere, by its address or its pasted manifest. Nothing is added before
 * what it does has been read.
 */
export function EnrollDialog({ url, onClose }: { url?: string; onClose: () => void }) {
  const t = useMessages().admin.enroll;
  const shared = useSharedMessages().common;
  const changed = useAppsChanged();
  const { done } = useUndoable();
  const [address, setAddress] = useState(url ?? '');
  const [manifest, setManifest] = useState('');
  const [pasting, setPasting] = useState(false);
  const [reviewed, setReviewed] = useState<Reviewed>();

  const review = useMutation({
    mutationFn: async (asked: { address: string } | { manifest: string }): Promise<Reviewed> => {
      if ('address' in asked) {
        const parsed = WebUrlSchema.safeParse(asked.address.trim());
        if (!parsed.success) throw new Refused(t.badAddress);
        const request = { url: parsed.data };
        try {
          return { request, review: await reviewEnrollment(request) };
        } catch (error) {
          if (error instanceof ApiError && error.status < 500) throw error;
          throw new Refused(t.silent(parsed.data));
        }
      }
      let json: unknown;
      try {
        json = JSON.parse(asked.manifest);
      } catch {
        throw new Refused(t.badManifest);
      }
      const app = AppManifestSchema.safeParse(json);
      if (!app.success) throw new Refused(t.badManifest);
      const request = { manifest: app.data };
      return { request, review: await reviewEnrollment(request) };
    },
    onSuccess: setReviewed,
  });

  const add = useMutation({
    mutationFn: async (what: Reviewed) => (await enrollApp(what.request)).name,
    onSuccess: async (name) => {
      done({ message: t.added(name) });
      onClose();
      await changed();
    },
  });

  // Arriving with an address (`?enroll=`): it is read at once.
  const started = useRef(false);
  useEffect(() => {
    if (url && !started.current) {
      started.current = true;
      review.mutate({ address: url });
    }
  }, [url, review.mutate]);

  const error = (reviewed ? add.error : review.error)?.message;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t.title}
      actions={
        reviewed ? (
          <>
            <Button
              onClick={() => {
                setReviewed(undefined);
                add.reset();
              }}
            >
              {t.back}
            </Button>
            <Button variant="ink" busy={add.isPending} onClick={() => add.mutate(reviewed)}>
              {t.add}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{shared.cancel}</Button>
            <Button
              variant="ink"
              busy={review.isPending}
              onClick={() => review.mutate(pasting ? { manifest } : { address })}
            >
              {t.review}
            </Button>
          </>
        )
      }
    >
      {reviewed ? (
        <Summary reviewed={reviewed} />
      ) : (
        <>
          {pasting ? (
            <TextArea
              label={t.manifest}
              value={manifest}
              rows={10}
              onChange={(event) => setManifest(event.target.value)}
            />
          ) : (
            <Field
              label={t.address}
              value={address}
              inputMode="url"
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && review.mutate({ address })}
            />
          )}
          <div>
            <Button
              variant="bare"
              size="small"
              onClick={() => {
                setPasting(!pasting);
                review.reset();
              }}
            >
              {pasting ? t.useAddress : t.paste}
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-coral-ink">
          {error}
        </p>
      )}
    </Dialog>
  );
}
