import csv
import os
from bs4 import BeautifulSoup

def extract_content_by_class(file_path, class_name):
    """Извлекает содержимое элемента с указанным классом из HTML-файла"""
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read()
        
        soup = BeautifulSoup(content, 'html.parser')
        
        # Ищем элемент по классу
        # В данном случае в файле inbox_p2.csv классы указаны как "class="container-fluid""
        # Нужно обработать это строку, чтобы извлечь имя класса
        if 'class="' in class_name:
            class_name = class_name.split('class="')[1].split('"')[0]
        
        element = soup.find(class_=class_name)
        
        if element:
            return str(element)
        else:
            # Если не найден элемент с указанным классом, пробуем найти по другим атрибутам
            # Разбиваем строку класса и ищем элемент
            class_parts = class_name.split()
            for part in class_parts:
                element = soup.find(class_=part)
                if element:
                    return str(element)
        
        # Если ничего не найдено, возвращаем пустую строку
        return ""
    except Exception as e:
        print(f"Ошибка при обработке файла {file_path}: {e}")
        return ""

def main():
    # Читаем CSV файл
    with open('downloads.csv', 'r', encoding='cp1251') as csvfile:
        reader = csv.reader(csvfile, delimiter=';')
        rows = list(reader)
    
    # Добавляем новые заголовки
    header = rows[0]
    header.extend(['Cut', 'Cut2'])
    
    # Создаем папку cut внутри папки с датой
    # Берем путь из первой строки данных, чтобы определить путь к папке с датой
    if len(rows) > 1:
        first_file_path = rows[1][3]  # FilePath находится в 4-й колонке (индекс 3)
        # Исправляем путь к файлу, убирая '../' и заменяя на './'
        first_file_path = first_file_path.replace('../', './')
        # Извлекаем путь к папке с датой (до "/downloaded/")
        date_folder_path = os.path.dirname(first_file_path)
        cut_folder_path = os.path.join(os.path.dirname(date_folder_path), 'cut')
        cut_folder_path = cut_folder_path.replace('\\', '/')  # Заменяем обратные слеши на прямые для совместимости
        os.makedirs(cut_folder_path, exist_ok=True)
    
    # Обрабатываем каждую строку данных
    for i in range(1, len(rows)):
        row = rows[i]
        
        # Получаем пути и классы из строки
        file_path = row[3]  # FilePath
        file_path = file_path.replace('../', './')  # Исправляем путь к файлу
        class_name = row[4]  # Class
        file_path2 = row[5] if len(row) > 5 else None  # FilePath2
        if file_path2:  # Исправляем путь ко второму файлу, если он существует
            file_path2 = file_path2.replace('../', './')
        class_name2 = row[6] if len(row) > 6 else None  # Class2
        
        # Извлекаем имя файла без расширения для формирования имени выходного файла
        file_name = os.path.splitext(os.path.basename(file_path))[0]
        
        # Обрезаем первый файл
        cut_content = extract_content_by_class(file_path, class_name)
        cut_file_path = os.path.join(cut_folder_path, f"{file_name}_cut.html")
        cut_file_path = cut_file_path.replace('\\', '/')  # Заменяем обратные слеши на прямые для совместимости
        
        with open(cut_file_path, 'w', encoding='utf-8') as f:
            f.write(cut_content)
        
        # Добавляем путь к обрезанному файлу в строку
        row.append(cut_file_path)
        
        # Обрезаем второй файл, если он указан
        if file_path2 and class_name2:
            file_name2 = os.path.splitext(os.path.basename(file_path2))[0]
            cut_content2 = extract_content_by_class(file_path2, class_name2)
            cut_file_path2 = os.path.join(cut_folder_path, f"{file_name2}_cut2.html")
            cut_file_path2 = cut_file_path2.replace('\\', '/')  # Заменяем обратные слеши на прямые для совместимости
            
            with open(cut_file_path2, 'w', encoding='utf-8') as f:
                f.write(cut_content2)
            
            row.append(cut_file_path2)
        else:
            row.append("")  # Пустая строка, если второй файл не указан
    
    # Записываем обновленный CSV файл
    with open('cuts.csv', 'w', newline='', encoding='cp1251') as csvfile:
        writer = csv.writer(csvfile, delimiter=';')
        writer.writerows(rows)

if __name__ == "__main__":
    main()