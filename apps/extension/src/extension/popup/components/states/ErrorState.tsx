import React, { useState } from 'react';
import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { ErrorStateProps } from '@mbd/core/types';
import { CenteredState } from '@/extension/popup/components/states/CenteredState';
import { reloadActiveTab } from '@/extension/shared/active-tab/collect-active-tab';

export const ErrorState: React.FC<ErrorStateProps> = ({ message, fix, onRetry }) => {
  const [reloading, setReloading] = useState(false);

  const act = (): void => {
    if (fix === 'allow') {
      void chrome.permissions.request({ origins: ['<all_urls>'] }).then((granted) => { if (granted) onRetry(); }, () => {});
    } else if (fix === 'reload') {
      setReloading(true);
      void reloadActiveTab().then(onRetry, onRetry);
    } else onRetry();
  };

  return (
    <CenteredState
      tone="warning"
      icon={<ExclamationTriangleIcon className="mbd:h-[22px] mbd:w-[22px]" />}
      title="Can't read this page"
      body={message.replace(/^Can't read this page:\s*/i, '') || 'Some pages (chrome://, the Web Store, PDFs) are restricted and can\'t be scanned.'}
      action={
        <button onClick={act} disabled={reloading} className="btn btn-ghost">
          {fix !== 'allow' && <ArrowPathIcon className="mbd:h-4 mbd:w-4" />}
          <span>{fix === 'allow' ? 'Allow access' : fix === 'reload' ? (reloading ? 'Reloading…' : 'Reload this tab') : 'Try again'}</span>
        </button>
      }
    />
  );
};
