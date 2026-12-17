import React from "react";

export const KeyboardHint: React.FC<{ keys: string }> = ({ keys }) => (
  <kbd className="kbd">{keys}</kbd>
);
