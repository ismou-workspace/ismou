import type { SettingsBlock } from '@ismou-workspace/contracts';
import { Notice } from '@ismou-workspace/ui';
import { useRenderer } from '../renderer-context';

export function NoticeBlock({ block }: { block: Extract<SettingsBlock, { block: 'notice' }> }) {
  const { act, offline, running } = useRenderer();
  const { action } = block;
  const busy = action !== undefined && running === action.id;
  return (
    <Notice
      tone={block.tone}
      title={block.title}
      {...(action &&
        !action.disabled &&
        !offline && {
          action: { label: action.label, onAct: () => act(action), busy },
        })}
    >
      {block.text}
      {action?.disabled && <p className="text-small">{action.disabled}</p>}
    </Notice>
  );
}
