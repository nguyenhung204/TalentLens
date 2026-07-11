import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';
import React from 'react';

// Global mock for @phosphor-icons/react to avoid EMFILE errors from loading thousands of icon files
// Individual test files can override this with their own vi.mock() calls
vi.mock('@phosphor-icons/react', () => {
  const createIcon = (name: string) => {
    const IconComponent = (props: Record<string, unknown>) =>
      React.createElement('span', {
        'data-testid': `icon-${name}`,
        'aria-hidden': 'true',
        ...props,
      });
    IconComponent.displayName = name;
    return IconComponent;
  };

  return {
    Globe: createIcon('Globe'),
    SpinnerGap: createIcon('SpinnerGap'),
    Spinner: createIcon('Spinner'),
    House: createIcon('House'),
    User: createIcon('User'),
    FileArrowUp: createIcon('FileArrowUp'),
    Briefcase: createIcon('Briefcase'),
    Microphone: createIcon('Microphone'),
    MicrophoneSlash: createIcon('MicrophoneSlash'),
    ChartBar: createIcon('ChartBar'),
    List: createIcon('List'),
    SignOut: createIcon('SignOut'),
    X: createIcon('X'),
    CaretLeft: createIcon('CaretLeft'),
    CaretRight: createIcon('CaretRight'),
    UploadSimple: createIcon('UploadSimple'),
    CheckCircle: createIcon('CheckCircle'),
    XCircle: createIcon('XCircle'),
    CircleNotch: createIcon('CircleNotch'),
    Plus: createIcon('Plus'),
    Clock: createIcon('Clock'),
    WarningCircle: createIcon('WarningCircle'),
    ArrowClockwise: createIcon('ArrowClockwise'),
    Trash: createIcon('Trash'),
    FilePdf: createIcon('FilePdf'),
    SpeakerSimpleX: createIcon('SpeakerSimpleX'),
    SpeakerSimpleHigh: createIcon('SpeakerSimpleHigh'),
    SquaresFour: createIcon('SquaresFour'),
    Question: createIcon('Question'),
  };
});
