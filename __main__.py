"""압편 테이블톡 · 서울 전용 서버 준비 및 배포"""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
from datetime import datetime, timezone
import socket
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

REGION = 'ap-seoul-1'
SHAPE = 'VM.Standard.A1.Flex'
ROOT = Path.home() / '.appyeon' / 'seoul'
BUNDLE = Path(sys.argv[0]).resolve()
NETWORK = '10.73.0.0/16'
SUBNET = '10.73.1.0/24'
MARK = 'APPYEON_HOST_ED25519='
PLAN = '서울 · Ubuntu 24.04 ARM64 · A1 2 OCPU / 12 GB · 부트 볼륨 50 GB · 웹 80, 443 · SSH 지정 IPv4 한 개'
class Stop(Exception):
    pass

def require(condition, error):
    if not condition:
        raise Stop(error)

def public(ip):
    try:
        a = ipaddress.IPv4Address(ip)
        require(a.is_global and not a.is_multicast and not a.is_reserved, '공인 IPv4가 필요합니다.')
        return str(a)
    except ValueError:
        raise Stop('공인 IPv4를 확인하세요.')

def check_dns(host, ip):
    require(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.duckdns\.org', host), 'DuckDNS 주소를 확인하세요.')
    found = {v[-1][0] for v in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
    require(found == {public(ip)}, 'DuckDNS와 대상 공인 IPv4가 다릅니다. 설치를 보류합니다.')

def verify_files():
    with zipfile.ZipFile(BUNDLE) as z:
        spec = json.loads(z.read('checksums.json'))
        expected = set(spec) | {'checksums.json'}
        require(len(expected) == len(z.namelist()) and set(z.namelist()) == expected, '패키지 목록이 다릅니다.')
        for name, value in spec.items():
            require(re.fullmatch('[A-Za-z0-9._/-]+', name) and '..' not in name.split('/') and not name.startswith('/'), '비정상 파일 경로입니다.')
            require(hashlib.sha256(z.read(name)).hexdigest() == value, '패키지 파일 손상 ' + name)
        require({'deploy/install.sh','deploy/backup.sh','deploy/Caddyfile.in','package-lock.json','server/dev.ts','src/main.tsx','__main__.py'} <= set(spec), '설치 파일이 빠졌습니다.')
        return len(spec)

def compact(value):
    return json.dumps(value, separators=(',',':'))

def run(cmd, **opts):
    try:
        return subprocess.run(cmd, check=True, **opts)
    except FileNotFoundError:
        raise Stop('명령을 찾을 수 없습니다. ' + cmd[0])
    except subprocess.CalledProcessError as exc:
        raise Stop('%s 실행 실패 (%s). 기존 자원은 삭제하지 않았습니다.' % (cmd[0], exc.returncode))

def oci(name, *options, **params):
    cmd = ['oci','--region',REGION,'--output','json'] + name.split() + list(options)
    for k, v in params.items():
        cmd += ['--' + k.replace('_','-'), compact(v) if isinstance(v, (list,dict,bool)) else str(v)]
    result = run(cmd, stdout=subprocess.PIPE).stdout
    if name.endswith('get-content'):
        return result.decode('ascii','ignore')
    if not result.strip() and name.endswith(' list'):
        return []
    return json.loads(result)['data']

def many(name, **params):
    rows = oci(name + ' list','--all', **params)
    require(isinstance(rows,list), '리소스 목록 확인 실패')
    return rows

def preflight(tenancy):
    require(re.fullmatch(r'ocid1\.tenancy\.oc1\.\.[a-z0-9]{12,}',tenancy), '상위 테넌시 OCID를 확인하세요.')
    regions = many('iam region-subscription',tenancy_id=tenancy)
    require(any(r['region-name'] == REGION and r['is-home-region'] is True for r in regions), '서울 홈 리전 전용입니다.')
    ads = many('iam availability-domain',compartment_id=tenancy)
    require(ads,'가용 도메인이 없습니다.')
    compartments = many('iam compartment',compartment_id=tenancy,compartment_id_in_subtree=True,access_level='ANY',lifecycle_state='ACTIVE')
    total = 0
    for cid in [tenancy]+[c['id'] for c in compartments]:
        for i in many('compute instance',compartment_id=cid):
            if i['lifecycle-state'] != 'TERMINATED':
                require(i['shape'] != SHAPE, '기존 A1 서버를 발견했습니다. 새 서버를 생성하지 않습니다.')
        for name in ['bv volume','bv boot-volume']:
            for ad in ads:
                for disk in many(name,compartment_id=cid,availability_domain=ad['name']):
                    if disk['lifecycle-state'] != 'TERMINATED':
                        total += int(disk['size-in-gbs'])
    require(total + 50 <= 200, '기존 디스크와 합쳐 200 GB를 초과합니다.')
    imgs = many('compute image',compartment_id=tenancy,shape=SHAPE,operating_system='Canonical Ubuntu',sort_by='TIMECREATED',sort_order='DESC')
    valid = [i for i in imgs if re.fullmatch(r'Canonical-Ubuntu-24\.04(?:-Minimal)?-aarch64-[0-9.]+-\d+', i['display-name']) and i.get('compartment-id') is None and i.get('lifecycle-state')=='AVAILABLE']
    require(valid,'호환되는 공식 Ubuntu 24.04 ARM64 이미지를 찾을 수 없습니다.')
    return ads[0]['name'], valid[0]['id']

def rules(ip):
    result = []
    for port in (80,443,22):
        src = public(ip)+'/32' if port==22 else '0.0.0.0/0'
        result.append(dict(protocol='6',source=src,sourceType='CIDR_BLOCK',isStateless=False,tcpOptions={'destinationPortRange':{'min':port,'max':port}}))
    result.append(dict(protocol='1',source='0.0.0.0/0',isStateless=False,icmpOptions={'type':3,'code':4}))
    return result

def save(s):
    tmp = ROOT/'state.new'
    tmp.write_text(json.dumps(s,indent=2)+'\n')
    tmp.replace(ROOT/'state.json')

def read_state():
    return json.loads((ROOT/'state.json').read_text())

def public_ip(vm):
    rows=oci('compute instance list-vnics','--all',instance_id=vm)
    candidates = [r['public-ip'] for r in rows if r.get('is-primary') and r.get('public-ip')]
    require(len(candidates)==1, '공인 IP가 아직 준비되지 않았습니다.')
    return public(candidates[0])

def provision(args):
    require(args.free_account,'상시 무료 적용 여부와 당월 사용량을 확인해야 생성할 수 있습니다.')
    addr = public(args.ssh_ip)
    tenant = args.tenancy
    ROOT.mkdir(parents=True,exist_ok=True,mode=0o700)
    require(ROOT.stat().st_mode & 0o077 == 0 and not ROOT.is_symlink(),'전용 폴더 접근 권한을 확인하세요.')
    state = ROOT/'state.json'
    if state.exists():
        s = read_state()
        require(s['tenancy']==tenant and s['ssh']==addr,'기존 배포 대상과 설정이 다릅니다.')
        if 'vm' in s:
            print('기존 서버',public_ip(s['vm']))
            return
    else:
        s={'tenancy':tenant,'ssh':addr}
    ad, image = preflight(tenant)
    if not state.exists():
        require(not any(r['display-name']=='appyeon-network' and r['lifecycle-state']!='TERMINATED' for r in many('network vcn', compartment_id=tenant)), '동일 이름의 네트워크가 있습니다.')
        save(s)
    key = ROOT/'server'
    if not key.exists():
        require('subnet' not in s,'기존 서버의 접속 키를 찾을 수 없습니다.')
        run(['ssh-keygen','-q','-t','ed25519','-f',str(key),'-C','appyeon-server','-N',''])
    require((ROOT/'server.pub').is_file(),'공개 키를 찾을 수 없습니다.')
    def make(name, service, **params):
        if name in s:
            return s[name]
        require('pending' not in s, '이전 생성 결과를 먼저 확인해야 합니다. 중복 생성 방지를 위해 중단합니다.')
        s['pending']=name
        save(s)
        print('준비 중',name,flush=True)
        obj=oci(service,compartment_id=tenant,display_name='appyeon-'+name,wait_for_state='RUNNING' if name=='vm' else 'AVAILABLE',**params)
        s[name]=obj['id']
        del s['pending']
        save(s)
        return s[name]
    vcn=make('network','network vcn create',cidr_block=NETWORK)
    gw=make('gateway','network internet-gateway create',vcn_id=vcn,is_enabled=True)
    rt=make('routes','network route-table create',vcn_id=vcn,route_rules=[dict(networkEntityId=gw,destination='0.0.0.0/0',destinationType='CIDR_BLOCK')])
    sec=make('access','network security-list create',vcn_id=vcn,ingress_security_rules=rules(addr),egress_security_rules=[dict(protocol='all',destination='0.0.0.0/0',isStateless=False)])
    subnet=make('subnet','network subnet create',vcn_id=vcn,cidr_block=SUBNET,prohibit_public_ip_on_vnic=False,security_list_ids=[sec],route_table_id=rt)
    init=ROOT/'hostkey.sh'
    init.write_text('#!/bin/bash\nset -eu\nread -r kind data extra < /etc/ssh/ssh_host_ed25519_key.pub\n[ "$kind" = ssh-ed25519 ]\necho "'+MARK+'$data" > /dev/console\n')
    vm=make('vm','compute instance launch',subnet_id=subnet,assign_public_ip=True,assign_private_dns_record=False,
            availability_domain=ad,image_id=image,shape=SHAPE,shape_config={'ocpus':2,'memoryInGBs':12},
            boot_volume_size_in_gbs=50,ssh_authorized_keys_file=ROOT/'server.pub',user_data_file=init)
    print('서버 공인 IPv4',public_ip(vm))

def hostkey(vm, ip):
    history=oci('compute console-history capture',instance_id=vm,wait_for_state='SUCCEEDED',wait_interval_seconds=4)
    output=oci('compute console-history get-content',instance_console_history_id=history['id'],file='-')
    keys=set(re.findall(MARK+r'([A-Za-z0-9+/]{68})[\r\n]',output))
    require(len(keys)==1,'부팅 기록의 SSH 호스트 공개 키 확인이 필요합니다. 연결을 중단합니다.')
    k=keys.pop()
    require(k.startswith('AAAAC3NzaC1lZDI1NTE5AAAAI'), '서버 키 형식 오류')
    return ip+' ssh-ed25519 '+k+'\n'

def target(domain=None):
    s=read_state()
    require('vm' in s,'서버 생성이 완료되지 않았습니다.')
    ip=public_ip(s['vm'])
    if domain:
        check_dns(domain,ip)
    trusted=ROOT/'known_hosts'
    if not trusted.exists():
        trusted.write_text(hostkey(s['vm'],ip))
    require(trusted.read_text().startswith(ip+' ssh-ed25519 '),'등록된 서버 키와 IP를 확인하세요.')
    opt=['-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+str(trusted),'-o','GlobalKnownHostsFile=/dev/null','-o','IdentitiesOnly=yes','-i',str(ROOT/'server')]
    dest='ubuntu@'+ip
    return dest, opt, ip

def backup():
    dest, opt, _ = target()
    d = ROOT/'backups'
    d.mkdir(mode=0o700, exist_ok=True)
    name = datetime.now(timezone.utc).strftime('tables-%Y%m%d-%H%M%S-%fZ.dump')
    with tempfile.TemporaryDirectory(dir=d) as out:
        tmp = Path(out)/'data'
        run(['ssh']+opt+[dest,'sudo -n /usr/local/sbin/appyeon-backup'])
        res = run(['ssh']+opt+[dest,'sha256sum appyeon-backup.dump'],stdout=subprocess.PIPE)
        sig = res.stdout.decode('ascii').split()[0]
        run(['scp']+opt+[dest+':appyeon-backup.dump',str(tmp)])
        digest=hashlib.sha256()
        with tmp.open('rb') as f:
            require(f.read(5)==b'PGDMP','PostgreSQL 백업 형식이 맞지 않습니다.')
            f.seek(0)
            for block in iter(lambda:f.read(1048576),b''):
                digest.update(block)
        require(sig==digest.hexdigest(),'백업 검증 실패')
        tmp.chmod(0o600)
        tmp.rename(d/name)
    print('백업 검증 완료',d/name)

def deploy(args):
    dest, opt, ip = target(args.domain)
    name='table-'+os.urandom(8).hex()+'.zip'
    run(['scp']+opt+[str(BUNDLE),dest+':'+name])
    digest=hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    command="cd ~ && echo '"+digest+'  '+name+"' | sha256sum -c - && sudo -n /usr/bin/python3 "+name+' local --domain '+args.domain+' --ip '+ip+' && rm -- '+name
    run(['ssh']+opt+[dest,command])
    with urllib.request.urlopen('https://'+args.domain+'/api/health',timeout=10) as resp:
        require(resp.geturl()=='https://'+args.domain+'/api/health' and json.load(resp).get('ok') is True,'외부 HTTPS 상태 확인 실패')
    print('외부 HTTPS 정상', 'https://'+args.domain+'/admin')

def local(args):
    check_dns(args.domain,args.ip)
    require(os.geteuid()==0,'Ubuntu 서버의 관리자 권한이 필요합니다.')
    with tempfile.TemporaryDirectory(prefix='appyeon-') as work:
        with zipfile.ZipFile(BUNDLE) as z:
            z.extractall(work)
        run(['/bin/bash',str(Path(work)/'deploy/install.sh'),args.domain,'--generate-staff'],cwd=work,stdin=subprocess.DEVNULL)

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=PLAN)
    cmds=p.add_subparsers(dest='command')
    cmds.add_parser('check')
    cmds.add_parser('backup')
    a=cmds.add_parser('provision')
    a.add_argument('--tenancy',required=True)
    a.add_argument('--ssh-ip',required=True)
    a.add_argument('--free-account',action='store_true',help='유료 전환이 없는 신규 계정과 당월 무료 잔여량 확인')
    for step in ('deploy','local'):
        b=cmds.add_parser(step)
        b.add_argument('--domain',required=True)
        if step=='local':
            b.add_argument('--ip',required=True)
    args=p.parse_args()
    n=verify_files()
    if args.command in (None,'check'):
        print(PLAN)
        print('파일 무결성 검사 완료',n,'개 · 계정 및 서버 변경 없음')
    elif args.command=='local':
        local(args)
    else:
        import fcntl
        ROOT.mkdir(parents=True,exist_ok=True,mode=0o700)
        require(ROOT.stat().st_mode & 0o077 == 0 and not ROOT.is_symlink(),'접근 권한 확인 필요')
        with (ROOT/'process.lock').open('a') as guard:
            fcntl.flock(guard,fcntl.LOCK_EX|fcntl.LOCK_NB)
            if args.command=='provision':
                provision(args)
            elif args.command=='backup':
                backup()
            else:
                deploy(args)
if __name__=='__main__':
    try:
        main()
    except (Stop, OSError, ValueError, zipfile.BadZipFile,KeyError) as e:
        sys.exit('작업 중단  '+str(e))
