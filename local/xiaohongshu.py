import json
import re
from datetime import datetime, timezone
from urllib.error import URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


MOBILE_AGENT = ('Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) '
                'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1')
NOTE_HOSTS = {'xhslink.cn', 'www.xhslink.cn', 'xiaohongshu.com', 'www.xiaohongshu.com'}
NOTE_PATH = re.compile(r'/(?:discovery/item|explore|user/profile/[0-9a-f]{24})/([0-9a-f]{24})/?\Z')
STATE = re.compile(r'window\.__INITIAL_STATE__\s*=\s*(.*?)</script>', re.S)
STATE_TOKEN = re.compile(r'"(?:[^"\\]|\\.)*"|\bundefined\b')


def secure_url(url, media=False):
    parsed = urlsplit(url)
    host = parsed.hostname or ''
    valid_host = host.endswith('.xhscdn.com') if media else host in NOTE_HOSTS
    if not valid_host or parsed.scheme not in ('http', 'https') or parsed.username is not None or parsed.port not in (None, 443):
        raise ValueError('请选择小红书分享链接。' if not media else '笔记的素材地址无效。')
    return urlunsplit(('https', host, parsed.path, parsed.query, ''))


class NoteRedirect(HTTPRedirectHandler):
    def __init__(self, media):
        self.media = media

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, secure_url(newurl, self.media))


def open_url(url, media=False):
    headers = {'User-Agent': MOBILE_AGENT, 'Accept': 'text/html,application/xhtml+xml'}
    if media:
        headers.update(Accept='*/*', Referer='https://www.xiaohongshu.com/')
    request = Request(secure_url(url, media), headers=headers)
    try:
        return build_opener(NoteRedirect(media)).open(request, timeout=20)
    except (URLError, TimeoutError) as exc:
        raise ValueError('小红书素材暂时无法读取。' if media else '小红书笔记暂时无法打开。') from exc


def share_url(text):
    # Chat share cards sometimes escape the scheme colon and hostname dots.
    text = text.replace(r'\:', ':').replace(r'\.', '.')
    for match in re.finditer(r'https?://[^\s<>"，。；！？]+', text):
        try:
            url = secure_url(match[0].rstrip(').,;]'))
        except ValueError:
            continue
        parts = urlsplit(url)
        if NOTE_PATH.fullmatch(parts.path) or (parts.hostname in {'xhslink.cn', 'www.xhslink.cn'} and parts.path.strip('/')):
            return url
    raise ValueError('请粘贴小红书视频笔记链接或分享口令。')


def count(value):
    if isinstance(value, (int, str)):
        value = str(value).replace(',', '').strip()
        if re.fullmatch(r'[0-9]{1,15}', value):
            return int(value)
    return None


def visible_comments(rows, author):
    for row in rows:
        content = row.get('content')
        if isinstance(content, str) and content.strip():
            user = row.get('user') or {}
            yield {'text': content, 'author': bool(author and user.get('userId') == author),
                   'publishedAt': row.get('time'), 'replies': list(visible_comments(row.get('subComments') or [], author)),
                   'replyCount': count(row.get('subCommentCount'))}


def parse_note(page, final_url, share):
    path = NOTE_PATH.fullmatch(urlsplit(final_url).path)
    state = STATE.search(page)
    if not path or not state:
        raise ValueError('小红书未公开这条笔记，或链接已失效。')
    data = json.loads(STATE_TOKEN.sub(lambda m: 'null' if m[0] == 'undefined' else m[0], state[1]))
    detail = data.get('noteData', {}).get('data') or {}
    note = detail.get('noteData') or {}
    if note.get('noteId') != path[1]:
        raise ValueError('小红书未公开这条笔记，或链接已失效。')
    if note.get('type') != 'video':
        raise ValueError('请选择视频笔记。')
    media = (note.get('video') or {}).get('media') or {}
    streams = (media.get('stream') or {}).get('h264') or []
    videos = [stream for stream in streams if stream.get('masterUrl')]
    if not videos:
        raise ValueError('这条笔记没有可导入的视频。')
    video = max(videos, key=lambda row: (row.get('height') or 0, row.get('width') or 0))
    cover_id = (note.get('cover') or {}).get('fileId')
    images = note.get('imageList') or []
    cover = next((image for image in images if image.get('fileId') == cover_id), images[0] if images else {})
    cover_url = next((row['url'] for row in cover.get('infoList') or [] if row.get('imageScene') == 'H5_DTL' and row.get('url')), cover.get('url'))
    stats = note.get('interactInfo') or {}
    comments = detail.get('commentData') or {}
    author = note.get('user') or {}
    followers = count(author.get('fansCount', author.get('followerCount')))
    band = None if followers is None else '<1万' if followers < 10_000 else '1–10万' if followers < 100_000 else '10万+'
    record = {
        'id': note['noteId'], 'url': share, 'title': note.get('title') or '小红书视频',
        'author': author.get('nickName') or author.get('nickname') or '', 'description': note.get('desc') or '',
        'authorId': author.get('userId'), 'followerBand': band,
        'publishedAt': note.get('time'), 'fetchedAt': datetime.now(timezone.utc).isoformat(),
        'tags': list(dict.fromkeys(row['name'] for row in note.get('tagList') or [] if row.get('name'))),
        'metrics': {label: count(stats.get(field)) for label, field in (
            ('likes', 'likedCount'), ('saves', 'collectedCount'), ('comments', 'commentCount'), ('shares', 'shareCount'))},
        'comments': list(visible_comments(comments.get('comments') or [], author.get('userId'))),
        'hasMoreComments': comments.get('hasMore'),
    }
    return record, video['masterUrl'], cover_url


def read_note(text):
    url = share_url(text)
    try:
        with open_url(url) as response:
            page = response.read(5_000_001)
            if len(page) > 5_000_000:
                raise ValueError('小红书分享页面超出读取上限。')
            return parse_note(page.decode('utf-8'), response.geturl(), url)
    except (json.JSONDecodeError, KeyError, TypeError, AttributeError, UnicodeDecodeError) as exc:
        raise ValueError('暂时无法解析这条小红书笔记。') from exc
    except (URLError, TimeoutError) as exc:
        raise ValueError('小红书笔记暂时无法打开。') from exc


def download_media(url, path, max_bytes, media_type):
    try:
        with open_url(url, media=True) as response, path.open('wb') as output:
            if not response.headers.get_content_type().startswith(media_type):
                raise ValueError('笔记的素材格式无效。')
            length = count(response.headers.get('Content-Length'))
            if length is not None and not 0 < length <= max_bytes:
                raise ValueError('笔记素材超出可导入大小。')
            total = 0
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError('笔记素材超出可导入大小。')
                output.write(chunk)
            if not total or (length is not None and total != length):
                raise ValueError('笔记素材未下载完成。')
    except (URLError, TimeoutError) as exc:
        raise ValueError('小红书素材暂时无法读取。') from exc
