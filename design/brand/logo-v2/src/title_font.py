import sys
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

source, ttf, woff2 = sys.argv[1:4]
font = instancer.instantiateVariableFont(TTFont(source), {'wght': 650}, inplace=False)
names = font['name']
for key, value in {1: 'Unbounded Title', 2: 'Regular', 3: 'Unbounded-Title', 4: 'Unbounded Title', 6: 'Unbounded-Title', 16: None, 17: None, 25: None}.items():
    names.removeNames(nameID=key)
    if value:
        names.setName(value, key, 3, 1, 0x409)
        names.setName(value, key, 1, 0, 0)
if 'STAT' in font: del font['STAT']
chars = {*range(0x20, 0x7f), *range(0xa0, 0x180), *range(0x400, 0x460), 0x490, 0x491, 0x4b0, 0x4b1, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x201e, 0x2022, 0x2026, 0x2116, 0x20ac, 0x2122, 0x2212}
options = subset.Options()
options.name_IDs = ['*']
options.layout_features = ['kern', 'mark', 'mkmk', 'ccmp', 'locl', 'liga', 'calt']
options.notdef_outline = True
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=chars)
subsetter.subset(font)
font.save(ttf)
font.flavor = 'woff2'
font.save(woff2)
