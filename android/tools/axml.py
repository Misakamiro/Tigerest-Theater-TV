"""Minimal reader for the binary AndroidManifest.xml inside an APK.

`aapt2`/`apkanalyzer` would do this too, but the rest of the build tooling is
pure Python with no SDK path baked in, and the release check has to inspect the
packaged manifest of the real APK rather than a build intermediate. Only the
parts a manifest check needs are implemented: the string pool and the element
tree with typed attribute values.
"""
import struct

RES_STRING_POOL_TYPE = 0x0001
RES_XML_TYPE = 0x0003
RES_XML_START_ELEMENT_TYPE = 0x0102
RES_XML_END_ELEMENT_TYPE = 0x0103

TYPE_REFERENCE = 0x01
TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_HEX = 0x11
TYPE_INT_BOOLEAN = 0x12

UTF8_FLAG = 1 << 8


class Element:
    def __init__(self, name, attributes):
        self.name = name
        self.attributes = attributes
        self.children = []

    def find_all(self, name):
        found = []
        for child in self.children:
            if child.name == name:
                found.append(child)
            found.extend(child.find_all(name))
        return found

    def get(self, name, default=None):
        return self.attributes.get(name, default)


def _length8(data, offset):
    value = data[offset]
    offset += 1
    if value & 0x80:
        value = ((value & 0x7F) << 8) | data[offset]
        offset += 1
    return value, offset


def _length16(data, offset):
    value = struct.unpack_from('<H', data, offset)[0]
    offset += 2
    if value & 0x8000:
        value = ((value & 0x7FFF) << 16) | struct.unpack_from('<H', data, offset)[0]
        offset += 2
    return value, offset


def _string_pool(data, offset):
    header = struct.unpack_from('<HHIIIIII', data, offset)
    _, _, chunk_size, string_count, _, flags, strings_start, _ = header
    offsets = struct.unpack_from('<%dI' % string_count, data, offset + 28)
    base = offset + strings_start
    utf8 = bool(flags & UTF8_FLAG)
    strings = []
    for item in offsets:
        cursor = base + item
        if utf8:
            _, cursor = _length8(data, cursor)
            byte_count, cursor = _length8(data, cursor)
            strings.append(data[cursor:cursor + byte_count].decode('utf-8', 'replace'))
        else:
            char_count, cursor = _length16(data, cursor)
            strings.append(data[cursor:cursor + char_count * 2].decode('utf-16-le', 'replace'))
    return strings, offset + chunk_size


def _typed_value(data, offset):
    size, _, data_type, value = struct.unpack_from('<HBBI', data, offset)
    return data_type, value, offset + size


def parse(data):
    """Returns the root <manifest> element of a binary AndroidManifest."""
    magic, _ = struct.unpack_from('<HI', data, 0)
    if magic != RES_XML_TYPE:
        raise ValueError('not a binary XML document')
    pool = []
    offset = 8
    root = None
    stack = []
    while offset < len(data):
        chunk_type, header_size, chunk_size = struct.unpack_from('<HHI', data, offset)
        if chunk_type == RES_STRING_POOL_TYPE and not pool:
            pool, offset = _string_pool(data, offset)
            continue
        if chunk_type == RES_XML_START_ELEMENT_TYPE:
            # ResChunk_header (8) + lineNumber + comment, then ResXMLTree_attrExt:
            # ns, name, attributeStart, attributeSize, attributeCount, ...
            name_index, attribute_start, _, attribute_count, _ = struct.unpack_from('<IHHHH', data, offset + 20)
            attributes = {}
            cursor = offset + 16 + attribute_start
            for _ in range(attribute_count):
                _, attribute_name, raw_value = struct.unpack_from('<III', data, cursor)
                data_type, value, cursor = _typed_value(data, cursor + 12)
                key = pool[attribute_name]
                if data_type == TYPE_STRING:
                    attributes[key] = pool[value]
                elif data_type == TYPE_INT_BOOLEAN:
                    attributes[key] = value != 0
                elif data_type in (TYPE_INT_DEC, TYPE_INT_HEX, TYPE_REFERENCE):
                    attributes[key] = value
                elif raw_value != 0xFFFFFFFF and raw_value < len(pool):
                    attributes[key] = pool[raw_value]
                else:
                    attributes[key] = value
            element = Element(pool[name_index], attributes)
            if stack:
                stack[-1].children.append(element)
            elif root is None:
                root = element
            stack.append(element)
        elif chunk_type == RES_XML_END_ELEMENT_TYPE:
            if stack:
                stack.pop()
        offset += chunk_size
    if root is None:
        raise ValueError('no root element in binary AndroidManifest')
    return root
