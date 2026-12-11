import React from 'react';
import { Drawer } from '@mantine/core';

interface BottomSheetProps {
  opened: boolean;
  onClose: () => void;
  title?: string;
  zIndex?: number;
  children: React.ReactNode;
}

export default function BottomSheet({ opened, onClose, title, zIndex, children }: BottomSheetProps) {
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="bottom"
      size="auto"
      radius="lg"
      title={title}
      zIndex={zIndex}
      styles={{ content: { borderRadius: '16px 16px 0 0' } }}
    >
      <div className="sheet-handle" aria-hidden />
      {children}
    </Drawer>
  );
}
