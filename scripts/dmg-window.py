# The look of the installer window: rebuilds assets/dmg/DS_Store after a layout change. Run with:
#   uv run --no-project --with ds-store==1.3.1 --with mac-alias==2.2.2 python scripts/dmg-window.py
# npm run dist:mac only copies the result, so builds do not need uv.
import datetime, pathlib
from ds_store import DSStore
from mac_alias import Alias
from mac_alias.alias import TargetInfo, VolumeInfo, ALIAS_KIND_FILE, ALIAS_EJECTABLE_DISK

WIDTH, HEIGHT, TITLE_BAR = 640, 420, 32     # what background.svg is drawn for, plus Finder's title bar
VOLUME, FOLDER, FILE = 'Olympus', '.background', 'background.tiff'

# Finder finds the picture by volume name and path: dates and file numbers differ in every build.
then = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
volume = VolumeInfo(VOLUME, then, b'H+', ALIAS_EJECTABLE_DISK, 0, b'\0\0')
volume.posix_path = '/Volumes/' + VOLUME
target = TargetInfo(ALIAS_KIND_FILE, FILE, 0, 0, then, b'\0\0\0\0', b'\0\0\0\0')
target.folder_name = FOLDER
target.carbon_path = f'{VOLUME}:{FOLDER}:{FILE}'
target.posix_path = f'/{FOLDER}/{FILE}'
picture = Alias(volume=volume, target=target)

out = pathlib.Path(__file__).parent.parent / 'assets/dmg/DS_Store'
out.unlink(missing_ok=True)
with DSStore.open(str(out), 'w+') as d:
    d['.']['vSrn'] = ('long', 1)
    d['.']['bwsp'] = {
        'WindowBounds': f'{{{{300, 300}}, {{{WIDTH}, {HEIGHT + TITLE_BAR}}}}}',
        'ContainerShowSidebar': False, 'ShowSidebar': False, 'ShowToolbar': False,
        'ShowStatusBar': False, 'ShowPathbar': False, 'ShowTabView': False, 'SidebarWidth': 0,
    }
    d['.']['icvl'] = ('type', b'icnv')
    d['.']['icvp'] = {
        'viewOptionsVersion': 1, 'backgroundType': 2, 'backgroundImageAlias': picture.to_bytes(),
        'backgroundColorRed': 1.0, 'backgroundColorGreen': 1.0, 'backgroundColorBlue': 1.0,
        'arrangeBy': 'none', 'iconSize': 120.0, 'textSize': 13.0, 'labelOnBottom': True,
        'gridSpacing': 100.0, 'gridOffsetX': 0.0, 'gridOffsetY': 0.0,
        'showIconPreview': True, 'showItemInfo': False,
    }
    d['Olympus.app']['Iloc'] = (170, 190)
    d['Applications']['Iloc'] = (470, 190)
    # When Finder shows hidden files, the installer's own support files go below the window.
    for i, name in enumerate(('.background', '.VolumeIcon.icns', '.DS_Store', '.fseventsd')):
        d[name]['Iloc'] = (120 + 130 * i, 700)
print(out)
