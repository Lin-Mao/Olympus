// Stable keys in projects.json. The renderer supplies both appearances for each key.
export const projectColors = {
  blue: 'Mist blue', teal: 'Teal', sage: 'Sage', terracotta: 'Terracotta',
  rose: 'Dusty rose', lavender: 'Lavender', indigo: 'Indigo', olive: 'Olive',
  amber: 'Amber', burgundy: 'Burgundy', walnut: 'Walnut', graphite: 'Graphite',
};

export const isProjectColor = key => typeof key === 'string' && Object.hasOwn(projectColors, key);
